---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/builder": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
---

`nextly migrate:check` and `nextly migrate:status --check` are gates a CI job or a deploy can read by exit code alone: 0 when all is in step, 2 when the project or the database is out of step, and 1 when the check could not run.

`migrate:check` now runs every check and reports every finding, each in the error shape, instead of stopping at the first, and lists every change not yet in a migration. Its findings exit 2, where they used to exit 1. It exits 1 only when it could not run, which is any failure that is not a mistake in the project's own files: no configuration, an invalid one, or a migrations folder it cannot read (the new `MIGRATIONS_FOLDER_UNREADABLE`), which is no longer read as an empty history. Where the newest migration has no snapshot, the pending list is withheld rather than compared with an older snapshot. A snapshot it cannot read ends it with 1, never as a missing snapshot. The pending-changes report now reads "3 schema changes are not in a migration yet:", followed by one line per change and "Create a migration for them: `nextly migrate:create`."

`migrate:status --check` exits 2 when a migration in the folder is not applied to the database, one failed, one applied is missing from the folder, one was edited since it ran, a rollback of one failed or stopped part-way (so the schema may not match it), or an old Schema Builder file changed since it was recognised, and 0 otherwise. While a migration is in progress it names the holder of the schema lock and exits 1, never waiting for the lock or taking it; it exits 1 too when it cannot read the lock, or a migration file in the folder, and when `DB_DIALECT` and `DATABASE_URL` name different databases, which still ends the command without `--check` with 2. The same holds on a local database when the person the command line acts as can't run it, such as one who was deactivated. With `--plugin`, a plugin name the configuration does not list, and of which the database records no migration, exits 1 instead of reading as in step. It reads the schema lock and the migration ledger in one read-only snapshot of the database, so a migration that runs while the check reads is never judged from its part-written record. No write of rows waits for that snapshot, except on a SQLite file in rollback-journal mode; on PostgreSQL and MySQL a statement that alters a table the check has read waits until the read ends. `migrate:status` writes nothing: SQLite's file is opened read-only, and a database file that is not there is reported, not created. On a SQLite database in WAL mode, SQLite's own two reader files (`-wal` and `-shm`) may appear beside it, as they do for any reader.
