---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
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

**Behaviour change:** every transaction opened through REST, the admin, plugin routes and the Direct API is now bounded on PostgreSQL: ended after 30 s with no statement running, and a lock wait gives up after 40 s (MySQL: the lock wait only). A site with its own long transaction opts out around it with `withTransactionBounds({ idleMs: 0 }, …)`, or changes the defaults with `db.transactionBounds` (`0` turns one off).

Before, a save stopped mid-transaction (a serverless instance paused after its response, for example) kept its locks, and every later save of the same content waited behind it. Now the stopped save is rolled back and answered "This save took too long and was cancelled. Nothing was saved. Try again.", and a save that waits too long for a lock is answered `DATABASE_BUSY` with a retry hint.

New, experimental: `withTransactionBounds(bounds, work)` from `nextly`, per call or around a whole job, hook or script, and `ctx.db.withTransactionBounds` for plugins, the same scope (`PluginTransactionBounds` in `@nextlyhq/plugin-sdk`). What it names wins over the site's values; `0` turns a bound off. Called inside a transaction that is already open, such as from an in-transaction hook, it holds that transaction from then on. The bounds apply to every outermost transaction however it is opened, a core service's, a repository's and a plugin's raw handle's included. `db.transactionBounds` takes whole milliseconds from `0` to `2147483647`, and a value outside that range fails the start naming it. See the new docs page, Transactions and their time limits. SQLite is unchanged. The CLI's `nextly migrate` and `nextly db:sync` are not held to these bounds. Waiting for Nextly's start from inside an open transaction is now refused in development and tests, and logged once in production.
