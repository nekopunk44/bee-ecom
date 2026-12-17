# Database migrations

Run `docker compose run --rm migrate` (Compose also runs it before API/worker).
Files are UTF-8, LF, named `NNNN_description.sql` and applied lexicographically.
Every migration runs in its own transaction. A session advisory lock serializes
concurrent runners. `schema_migrations` records filename, SHA-256 and applied time.
The runner rejects changed files, missing history and out-of-order additions.

A failed run logs one `migration_failed` line with a `reason` and codes, never the
error message, which may carry the host, the user or SQL:

| `reason`                                                             | Fields                | Example                     |
| -------------------------------------------------------------------- | --------------------- | --------------------------- |
| `missing_setting`                                                    | `setting`             | `PGHOST` is not set         |
| `connection`                                                         | `code`                | `ENOTFOUND`, `ECONNREFUSED` |
| `database`                                                           | `sqlstate`, `version` | `28P01` wrong password      |
| `applied_changed`, `applied_missing`, `out_of_order`, `invalid_name` | `version`             | an applied file was edited  |

`TIMEOUT` and `CLOSED` stand for a connection that timed out or was dropped. A
`database` failure names the migration that was running, if any.

Do not edit an applied migration. Add a forward migration. Do not put BEGIN,
COMMIT, VACUUM or CREATE INDEX CONCURRENTLY in these transaction-wrapped files.
Use a separately reviewed deployment procedure for online concurrent indexes.

Local Compose uses a single development database account. Before staging create
separate owner/migrator, API and worker roles. API needs business DML but not DDL;
worker needs only its queues and handler-specific tables. Never grant the runtime
superuser privileges. Migration credentials belong to the deployment job only.

For rolling deployments use expand/contract: add compatible schema, deploy code,
backfill, verify, then remove old schema in a later release. Take and test a backup
before destructive migrations. An application rollback does not undo migrations.
