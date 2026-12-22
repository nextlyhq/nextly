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

`nextly webhooks:prune` is now `nextly webhooks prune`. It runs the same retention pass with the same `--dry-run` and `--accept-data-loss`, and with retention switched off it still says so without opening a database. What changes:

- It takes `--json`, and its result is the record of the pass: how many rows it removed from `nextly_events` (by retention class) and `nextly_webhook_deliveries`, and the cut-off of each, so you can see it removed only rows older than that. A dry run gives the same counts as its plan.
- Each pass that runs is recorded as one row in the Activity log, with the rows it removed counted per table, naming the person the command line acted as where there was one.
- It runs wherever your database settings reach, a production database included, so a scheduled run on the server keeps working. On a database on your machine it still acts as the person `nextly whoami` names, who needs `update-webhooks`. On a database elsewhere there is no one to act as, so it runs as no one, and its Activity log row names no person. A database stamped production asks no `--production-database` of it: its own data-loss consent is the guard.
- It starts nothing of the site while it runs: no plugin start, no development schema sync.

Like every command on the operation list, it names its database as it starts, stops before reading anything when `--cwd` names another folder than the one it runs in, and ends a dry run against a SQLite file that is not there with 1, naming the missing file, where it used to end with 0.

`nextly webhooks:prune` keeps working, hidden from help, and names the new command on standard error.
