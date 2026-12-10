# Production database migration

This is a one-time, server-side copy from the production `DATABASE_URL` to a new PostgreSQL database. It does not return database rows or connection strings to the caller. The destination must be a separate, empty database with the same schema.

## Before running

1. Create the destination database and a database role/password in Neon. Keep the connection string private.
2. Take a Neon snapshot/backup of the destination if it already contains anything you need. The migration endpoint refuses to write to a non-empty destination.
3. Apply this repository's Prisma migrations to the destination. In a private terminal, enter the destination URL without putting it in shell history:

   ```zsh
   read -s "MIGRATION_TARGET_DATABASE_URL?Destination database URL: "
   echo
   export DATABASE_URL="$MIGRATION_TARGET_DATABASE_URL"
   npx prisma migrate deploy
   unset DATABASE_URL MIGRATION_TARGET_DATABASE_URL
   ```

   The command output should not print the connection string. If Prisma reports a migration error, stop and resolve the schema before proceeding.

4. In Vercel, add these **Production** environment variables:
   - `MIGRATION_TARGET_DATABASE_URL`: the new database's connection string.
   - `MIGRATION_SECRET`: a new, strong random secret used only for this migration.

   Keep the current `DATABASE_URL` pointed at the source. Redeploy after setting the variables so the migration endpoint receives them.
   Also remove the old `DEBUG_SECRET`; the diagnostic endpoint has been removed because its token was exposed in chat.
5. Confirm the deployment is healthy and the source database still serves the app. Put the app into a maintenance/read-only window before copying and keep writes paused until cutover is complete. The source uses a consistent snapshot, so writes made after the copy starts are not included.

## Run the copy

Send a single POST request with the migration secret in the Authorization header. Do not put the secret in the URL or share it in chat:

```zsh
read -s "MIGRATION_SECRET?Migration secret: "
echo
curl --fail-with-body -X POST \
  -H "Authorization: Bearer $MIGRATION_SECRET" \
  https://www.swasthify.in/api/admin/database-migration
unset MIGRATION_SECRET
```

The endpoint copies every public base table except Prisma's `_prisma_migrations` bookkeeping table, in foreign-key order. It validates that source columns exist in the destination with compatible types, permits additional nullable/defaulted destination columns, and checks that destination tables are empty. JSON and JSONB are transferred as serialized JSON text to preserve scalar values. The target inserts are transactional: an error rolls them back when possible. A successful response contains table names and row counts only.

If it returns a schema mismatch, stop. Do not change production `DATABASE_URL`; inspect the reported column differences, reconcile the destination schema without dropping source-only fields, and redeploy. If it returns an error or times out, do not assume the migration completed; check destination table counts before retrying. A partial commit should not occur because all target inserts run in one transaction, but verify this before any rerun. Error responses include a phase and PostgreSQL error code/constraint metadata, but never row values or connection details; share only that sanitized JSON if help is needed.

## Verify, then cut over

1. Save the successful response's table counts. Independently compare destination counts for every reported table with the source counts captured during the migration. Check important user, appointment, payment, lab report, and document records, plus representative foreign-key relationships.
2. Confirm referenced uploads still exist in the configured object storage. Database rows only copy file URLs and metadata; they do not copy S3 objects.
3. After verification, change Vercel's production `DATABASE_URL` to the destination connection string and redeploy. Do not change the source URL until the migration has passed checks.
4. Smoke-check sign-in and core read/write flows. If they fail, restore the previous source `DATABASE_URL` and redeploy.
5. Keep the source database intact until the new deployment has been stable and backups are confirmed. Then remove `MIGRATION_TARGET_DATABASE_URL`, `MIGRATION_SECRET`, and this temporary route, and redeploy.

## Safety limits

- The endpoint is production-only, POST-only, bearer-authenticated, and disabled unless both migration environment variables are configured.
- It refuses same-URL, schema-mismatched, or non-empty destinations. It never truncates or deletes destination data.
- It copies SQL rows only. It does not copy database roles, grants, extensions, or external object-storage files.
- Vercel function execution limits may be too short for a large database. If the request times out, stop and use an offline `pg_dump`/`pg_restore` workflow with authorized source credentials rather than repeatedly calling the endpoint.
