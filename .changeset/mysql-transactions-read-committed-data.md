---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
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
---

On MySQL, the transactions Nextly opens now read committed data, as on PostgreSQL. They ran at InnoDB's default, REPEATABLE READ, where every plain read of a transaction answers from one snapshot taken at its first read, so a read made after a row lock could miss a commit the lock had waited for, and decide on data that was already gone. The MySQL adapter now sets READ COMMITTED for each transaction it opens, just before it begins, so the connection's own level is unchanged, and a call joined to an open transaction sets nothing. A transaction that names its own level (`isolationLevel`) keeps it.

**For plugin authors.** A plain `ctx.db.transaction(fn)` on MySQL now sees what other connections commit while it runs, as it already did on PostgreSQL. To read several facts as they stood at one moment, pass `{ isolation: "snapshot" }`, which stays REPEATABLE READ and read-only on both.

**To keep REPEATABLE READ**, set `db: { mysql: { transactionIsolation: "repeatable read" } }` in `nextly.config.ts`. It reaches the adapter Nextly builds from `DB_DIALECT` and `DATABASE_URL` at start and in every CLI command; `initDatabase()` and the service dispatcher's fallback for a process Nextly has not started have no config, so theirs run at the default. An adapter you build yourself takes `createMySqlAdapter({ transactionIsolation: "repeatable read" })`, and refuses a value that is neither level. PostgreSQL and SQLite ignore the setting with a warning.

**The binary log.** READ COMMITTED needs row-based binary logging: with the binary log on and `binlog_format=STATEMENT`, InnoDB refuses writes made at READ COMMITTED (error 1665). The adapter reads `log_bin` and `binlog_format` when it connects, and on such a server keeps REPEATABLE READ for the transactions that name no level, with a warning naming the fix: set `binlog_format=ROW` (MySQL's default) or `MIXED`. The saves Nextly runs at READ COMMITTED by name, such as bulk updates and publishes, media locks and restores, still fail there with error 1665, as they did before.

**Sessions that start with autocommit off.** Where the server's sessions start with `autocommit=0`, a pooled connection can hold a transaction a statement left open, inside which MySQL refuses a level set for the next transaction (error 1568). The adapter reads `autocommit` when it connects too, and there sets no level: its transactions stay at REPEATABLE READ, with a warning naming the fix, `autocommit=1`.

The adapter reports the level it chose as a new optional capability, `transactionIsolation`, with the warning when it fell back. Nextly prints that warning once for each adapter it uses, at start and in each CLI command; the adapter does not log it itself. A transaction naming a level MySQL has no spelling for (a JavaScript caller's typo) gets the adapter's level, as PostgreSQL gives it its default.

**Raw transactions in migrations.** A migration unit's transaction opened again after a schema statement's implicit commit now runs at the adapter's level too, not the session's.
