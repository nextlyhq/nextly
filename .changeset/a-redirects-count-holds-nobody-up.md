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

Counting a redirect's hits holds nobody up, and what a proxy handler does in the database is held to the site's transaction limits.

- A server that a serverless host suspends in the middle of a count holds that redirect for 5 seconds at most on PostgreSQL. Other servers wait 1 second for it, keep their hits and write them with the next one.
- `db.transactionBounds` (30 seconds idle, 40 seconds waiting for a lock by default) now holds for proxy handlers too, as it does for a route's request, and for work they leave running after their answer. A handler that waits on another service inside a transaction for longer has that transaction ended: make the call outside it, or name limits of your own with `ctx.db.withTransactionBounds`.
