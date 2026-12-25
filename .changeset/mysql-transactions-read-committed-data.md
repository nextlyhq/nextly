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

On MySQL, the transactions Nextly opens read committed data, as on PostgreSQL: each read sees what other connections have committed by the time it runs. The MySQL adapter sets READ COMMITTED for each transaction it opens, just before it begins, and a call joined to an open transaction sets nothing. A transaction that names its own level (`isolationLevel`) keeps it. The server, and any proxy in front of it, must accept `SET TRANSACTION ISOLATION LEVEL`.

**For plugin authors.** A plain `ctx.db.transaction(fn)` on MySQL sees what other connections commit while it runs, as it does on PostgreSQL. To read several facts as they stood at one moment, pass `{ isolation: "snapshot" }`, which is REPEATABLE READ and read-only on both. A lock covers the rows it finds, not rows that aren't there yet: others can insert into the range it read.

**To keep REPEATABLE READ**, InnoDB's own default, set `db: { mysql: { transactionIsolation: "repeatable read" } }` in `nextly.config.ts`. It changes Nextly's own transactions only: nothing on the server, and no other app. It reaches the adapter Nextly builds from `DB_DIALECT` and `DATABASE_URL` at start and in every CLI command that loads the config; `initDatabase()` and the service dispatcher's fallback for a process Nextly has not started have no config, so theirs run at the default. An adapter you build yourself takes `createMySqlAdapter({ transactionIsolation: "repeatable read" })`, and refuses a value that is neither level. PostgreSQL and SQLite ignore the setting with a warning.

**Two server settings decide the level instead.** The adapter reads both when it connects, and reports a warning where one applies:

- A statement-based binary log (`binlog_format=STATEMENT`), under which InnoDB refuses writes made at READ COMMITTED (error 1665). The adapter sets REPEATABLE READ there. Saves that ask for READ COMMITTED themselves fail with that error: bulk updates and publishes, media locks, restores from the trash, and every save of an entry whose collection has an in-transaction hook, which with the page builder installed is every entry.
- Sessions that start with `autocommit=0`, where MySQL refuses a level while an earlier statement's transaction is open (error 1568). The adapter sets no level there, whatever the config says, so transactions run at the session's own. The saves listed above still ask for theirs: one that is refused fails, and what the earlier statement wrote is lost with it.

Both are server-wide settings, so changing one changes every other app on that server too. Before you change either, read [Transaction isolation](https://nextlyhq.com/docs/database/mysql#transaction-isolation) and check with whoever runs the server.

The adapter reports the level it sets as a new optional capability, `transactionIsolation`, with the warning where there is one. Nextly prints that warning once for each adapter it uses, at start and in each CLI command that opens the database; the adapter does not log it itself. A transaction naming a level MySQL has no spelling for (a JavaScript caller's typo) gets the adapter's level, as PostgreSQL gives it its default.

**Raw transactions in migrations.** A migration unit's transaction opened again after a schema statement's implicit commit runs at the adapter's level too.
