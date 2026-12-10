import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { Client } from "pg";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Column = { name: string; type: string; nullable: string };
type TableInfo = { name: string; columns: Column[] };

const quoteIdentifier = (value: string) => `"${value.replaceAll('"', '""')}"`;
const tableSql = (table: string) => `public.${quoteIdentifier(table)}`;

function authorized(request: NextRequest, secret: string) {
  const value = request.headers.get("authorization") ?? "";
  const token = value.startsWith("Bearer ") ? value.slice(7) : "";
  const expectedBytes = Buffer.from(secret);
  const tokenBytes = Buffer.from(token);
  return tokenBytes.length === expectedBytes.length && timingSafeEqual(tokenBytes, expectedBytes);
}

async function getTables(client: Client): Promise<TableInfo[]> {
  const result = await client.query<{
    table_name: string;
    column_name: string;
    data_type: string;
    udt_name: string;
    is_nullable: string;
    ordinal_position: number;
  }>(`
    SELECT c.table_name, c.column_name, c.data_type, c.udt_name,
           c.is_nullable, c.ordinal_position
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
      AND c.table_name <> '_prisma_migrations'
    ORDER BY c.table_name, c.ordinal_position
  `);

  const tables = new Map<string, Column[]>();
  for (const row of result.rows) {
    const columns = tables.get(row.table_name) ?? [];
    columns.push({
      name: row.column_name,
      type: row.data_type === "USER-DEFINED" ? row.udt_name : row.data_type,
      nullable: row.is_nullable,
    });
    tables.set(row.table_name, columns);
  }
  return [...tables].map(([name, columns]) => ({ name, columns }));
}

async function getCopyOrder(client: Client, tableNames: Set<string>) {
  const result = await client.query<{ child: string; parent: string }>(`
    SELECT child.relname AS child, parent.relname AS parent
    FROM pg_constraint fk
    JOIN pg_class child ON child.oid = fk.conrelid
    JOIN pg_namespace child_ns ON child_ns.oid = child.relnamespace
    JOIN pg_class parent ON parent.oid = fk.confrelid
    JOIN pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
    WHERE fk.contype = 'f' AND child_ns.nspname = 'public'
      AND parent_ns.nspname = 'public'
  `);

  const parents = new Map<string, Set<string>>();
  for (const name of tableNames) parents.set(name, new Set());
  for (const { child, parent } of result.rows) {
    if (child !== parent && tableNames.has(child) && tableNames.has(parent)) {
      parents.get(child)?.add(parent);
    }
  }

  const ordered: string[] = [];
  const remaining = new Set(tableNames);
  while (remaining.size) {
    const ready = [...remaining].filter((name) =>
      [...(parents.get(name) ?? [])].every((parent) => !remaining.has(parent)),
    );
    if (!ready.length) {
      throw new Error("Foreign-key cycle prevents a safe ordered copy");
    }
    for (const name of ready) {
      ordered.push(name);
      remaining.delete(name);
    }
  }
  return ordered;
}

function schemaDifference(source: TableInfo[], target: TableInfo[]) {
  const sourceByName = new Map(source.map((table) => [table.name, table]));
  const targetByName = new Map(target.map((table) => [table.name, table]));
  const differences: string[] = [];

  for (const name of new Set([...sourceByName.keys(), ...targetByName.keys()])) {
    const sourceTable = sourceByName.get(name);
    const targetTable = targetByName.get(name);
    if (!sourceTable || !targetTable) {
      differences.push(name);
      continue;
    }
    const normalize = (columns: Column[]) =>
      columns.map((column) => `${column.name}:${column.type}:${column.nullable}`).join("|");
    if (normalize(sourceTable.columns) !== normalize(targetTable.columns)) {
      differences.push(name);
    }
  }
  return differences;
}

export async function POST(request: NextRequest) {
  const secret = process.env.MIGRATION_SECRET;
  if (process.env.NODE_ENV !== "production" || !secret) {
    return NextResponse.json({ error: "Migration is disabled" }, { status: 404 });
  }
  if (!authorized(request, secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sourceUrl = process.env.DATABASE_URL;
  const targetUrl = process.env.MIGRATION_TARGET_DATABASE_URL;
  if (!sourceUrl || !targetUrl) {
    return NextResponse.json({ error: "Migration database configuration is incomplete" }, { status: 503 });
  }
  if (sourceUrl === targetUrl) {
    return NextResponse.json({ error: "Source and destination must be different databases" }, { status: 400 });
  }

  const source = new Client({ connectionString: sourceUrl, connectionTimeoutMillis: 15000 });
  const target = new Client({ connectionString: targetUrl, connectionTimeoutMillis: 15000 });
  let targetTransactionOpen = false;
  let sourceTransactionOpen = false;

  try {
    await Promise.all([source.connect(), target.connect()]);
    await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    sourceTransactionOpen = true;
    await target.query("BEGIN");
    targetTransactionOpen = true;

    const sourceTables = await getTables(source);
    const targetTables = await getTables(target);
    const differences = schemaDifference(sourceTables, targetTables);
    if (differences.length) {
      await target.query("ROLLBACK");
      targetTransactionOpen = false;
      return NextResponse.json(
        { error: "Source and destination schemas differ", tables: differences },
        { status: 409 },
      );
    }

    for (const table of targetTables) {
      const existing = await target.query(`SELECT 1 FROM ${tableSql(table.name)} LIMIT 1`);
      if (existing.rowCount) {
        await target.query("ROLLBACK");
        targetTransactionOpen = false;
        return NextResponse.json(
          { error: "Destination must be empty before migration", table: table.name },
          { status: 409 },
        );
      }
    }

    const order = await getCopyOrder(source, new Set(sourceTables.map((table) => table.name)));
    const tableByName = new Map(sourceTables.map((table) => [table.name, table]));
    const rowCounts: Record<string, number> = {};

    for (const name of order) {
      const columns = tableByName.get(name)!.columns.map((column) => column.name);
      const quotedColumns = columns.map(quoteIdentifier).join(", ");
      const batchSize = Math.max(1, Math.floor(50000 / columns.length));
      let offset = 0;
      let copied = 0;

      while (true) {
        const rows = await source.query(
          `SELECT ${quotedColumns} FROM ${tableSql(name)} ORDER BY ctid LIMIT $1 OFFSET $2`,
          [batchSize, offset],
        );
        if (!rows.rows.length) break;

        const values: unknown[] = [];
        const tuples = rows.rows.map((row: Record<string, unknown>, rowIndex: number) => {
          const placeholders = columns.map((column, columnIndex) => {
            values.push(row[column]);
            return `$${rowIndex * columns.length + columnIndex + 1}`;
          });
          return `(${placeholders.join(", ")})`;
        });

        await target.query(
          `INSERT INTO ${tableSql(name)} (${quotedColumns}) VALUES ${tuples.join(", ")}`,
          values,
        );
        copied += rows.rows.length;
        offset += rows.rows.length;
      }
      rowCounts[name] = copied;
    }

    await target.query("COMMIT");
    targetTransactionOpen = false;
    await source.query("COMMIT");
    sourceTransactionOpen = false;
    return NextResponse.json({ success: true, tablesCopied: order.length, rowCounts });
  } catch {
    if (targetTransactionOpen) await target.query("ROLLBACK").catch(() => undefined);
    if (sourceTransactionOpen) await source.query("ROLLBACK").catch(() => undefined);
    return NextResponse.json(
      { error: "Migration failed; destination transaction was rolled back when possible" },
      { status: 500 },
    );
  } finally {
    await Promise.all([source.end().catch(() => undefined), target.end().catch(() => undefined)]);
  }
}
