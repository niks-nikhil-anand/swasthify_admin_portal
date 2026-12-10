import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { Client } from "pg";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Column = { name: string; type: string; nullable: string; default: string | null };
type TableInfo = { name: string; columns: Column[] };
type SchemaDifference = {
  table: string;
  missingInSource?: string[];
  missingInDestination?: string[];
  changedColumns?: string[];
};

const quoteIdentifier = (value: string) => `"${value.replaceAll('"', '""')}"`;
const tableSql = (table: string) => `public.${quoteIdentifier(table)}`;

function authorized(request: NextRequest, secret: string) {
  const value = request.headers.get("authorization") ?? "";
  const token = value.startsWith("Bearer ") ? value.slice(7) : "";
  const tokenBytes = Buffer.from(token);
  const expectedBytes = Buffer.from(secret);
  return tokenBytes.length === expectedBytes.length && timingSafeEqual(tokenBytes, expectedBytes);
}

async function getTables(client: Client): Promise<TableInfo[]> {
  const result = await client.query<{
    table_name: string;
    column_name: string;
    data_type: string;
    udt_name: string;
    is_nullable: string;
    column_default: string | null;
    ordinal_position: number;
  }>(`
    SELECT c.table_name, c.column_name, c.data_type, c.udt_name,
           c.is_nullable, c.column_default, c.ordinal_position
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
      default: row.column_default,
    });
    tables.set(row.table_name, columns);
  }
  return [...tables].map(([name, columns]) => ({ name, columns }));
}

async function fingerprint(client: Client, table: string, columns: Column[]) {
  const values: unknown[] = [];
  const pairs = columns.map((column, index) => {
    values.push(column.name);
    return `$${index + 1}::text, t.${quoteIdentifier(column.name)}`;
  });
  const result = await client.query<{ data: string }>(
    `SELECT jsonb_build_object(${pairs.join(", ")})::text AS data FROM ${tableSql(table)} AS t`,
    values,
  );
  const rowHashes = result.rows.map(({ data }) =>
    createHash("sha256").update(data).digest("hex"),
  ).sort();
  const checksum = createHash("sha256").update(rowHashes.join("\n")).digest("hex");
  return { rows: result.rowCount ?? result.rows.length, checksum };
}

export async function GET(request: NextRequest) {
  const secret = process.env.MIGRATION_SECRET;
  if (process.env.NODE_ENV !== "production" || !secret) {
    return NextResponse.json({ error: "Verification is disabled" }, { status: 404 });
  }
  if (!authorized(request, secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sourceUrl = process.env.DATABASE_URL;
  const targetUrl = process.env.MIGRATION_TARGET_DATABASE_URL;
  if (!sourceUrl || !targetUrl) {
    return NextResponse.json({ error: "Verification database configuration is incomplete" }, { status: 503 });
  }
  if (sourceUrl === targetUrl) {
    return NextResponse.json({ error: "Source and destination must be different databases" }, { status: 400 });
  }

  const source = new Client({ connectionString: sourceUrl, connectionTimeoutMillis: 15000 });
  const target = new Client({ connectionString: targetUrl, connectionTimeoutMillis: 15000 });
  let sourceTransactionOpen = false;
  let targetTransactionOpen = false;

  try {
    await Promise.all([source.connect(), target.connect()]);
    await Promise.all([
      source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"),
      target.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"),
    ]);
    sourceTransactionOpen = true;
    targetTransactionOpen = true;

    const [sourceTables, targetTables] = await Promise.all([getTables(source), getTables(target)]);
    const sourceByName = new Map(sourceTables.map((table) => [table.name, table]));
    const targetByName = new Map(targetTables.map((table) => [table.name, table]));
    const tableNames = [...new Set([...sourceByName.keys(), ...targetByName.keys()])].sort();
    const schemaDifferences: SchemaDifference[] = tableNames.flatMap((name): SchemaDifference[] => {
      const sourceTable = sourceByName.get(name);
      const targetTable = targetByName.get(name);
      if (!sourceTable || !targetTable) {
        return sourceTable
          ? [{ table: name, missingInDestination: sourceTable.columns.map(({ name: column }) => column) }]
          : [{ table: name, missingInSource: targetTable!.columns.map(({ name: column }) => column) }];
      }

      const sourceColumns = new Map(sourceTable.columns.map((column) => [column.name, column]));
      const targetColumns = new Map(targetTable.columns.map((column) => [column.name, column]));
      const missingInSource = [...targetColumns]
        .filter(([column, definition]) =>
          !sourceColumns.has(column) && definition.nullable !== "YES" && definition.default === null,
        )
        .map(([column]) => column);
      const missingInDestination = [...sourceColumns.keys()].filter((column) => !targetColumns.has(column));
      const changedColumns = [...sourceColumns].flatMap(([column, sourceDefinition]) => {
        const targetDefinition = targetColumns.get(column);
        return targetDefinition && (
          sourceDefinition.type !== targetDefinition.type ||
          (sourceDefinition.nullable === "YES" && targetDefinition.nullable === "NO")
        ) ? [column] : [];
      });

      return missingInSource.length || missingInDestination.length || changedColumns.length
        ? [{
            table: name,
            ...(missingInSource.length ? { missingInSource } : {}),
            ...(missingInDestination.length ? { missingInDestination } : {}),
            ...(changedColumns.length ? { changedColumns } : {}),
          }]
        : [];
    });

    if (schemaDifferences.length) {
      return NextResponse.json(
        { error: "Source and destination schemas differ", schemaDifferences },
        { status: 409 },
      );
    }

    const tables = [];
    for (const name of tableNames) {
      const sourceColumns = sourceByName.get(name)!.columns;
      const [sourceFingerprint, targetFingerprint] = await Promise.all([
        fingerprint(source, name, sourceColumns),
        fingerprint(target, name, sourceColumns),
      ]);
      tables.push({
        table: name,
        sourceRows: sourceFingerprint.rows,
        destinationRows: targetFingerprint.rows,
        rowCountsMatch: sourceFingerprint.rows === targetFingerprint.rows,
        contentsMatch: sourceFingerprint.checksum === targetFingerprint.checksum,
      });
    }

    return NextResponse.json({
      success: tables.every((table) => table.rowCountsMatch && table.contentsMatch),
      tablesChecked: tables.length,
      tables,
    });
  } catch {
    return NextResponse.json({ error: "Database verification failed" }, { status: 500 });
  } finally {
    if (sourceTransactionOpen) await source.query("ROLLBACK").catch(() => undefined);
    if (targetTransactionOpen) await target.query("ROLLBACK").catch(() => undefined);
    await Promise.all([source.end().catch(() => undefined), target.end().catch(() => undefined)]);
  }
}
