---
"nextly": patch
"create-nextly-app": patch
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
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-ai": patch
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

PostgreSQL now connects through a transaction-mode connection pooler (PgBouncer, Supavisor, Neon's pooled host) as it ships. **The 15-second default statement timeout is no longer sent at startup** (30 seconds on Neon), because a stock PgBouncer refuses that startup parameter and the app could not connect. To keep a limit, set it on the database role, which reaches every connection through any pooler: `ALTER ROLE <role> SET statement_timeout = '15s';`. An explicit `statementTimeout` still works where the pooler passes it on.

A pooler that refuses a startup parameter now fails the connect with an error naming it and both fixes. With `db.postgres.schema` set, connect fails if the server is not using that schema (a pooler or a URL `options` dropped `search_path`) rather than writing to `public`. A query is no longer retried once it was sent, so a write is never applied twice. Neon and Supabase are detected from the host alone. `pool.maxLifetimeMs` now closes connections that old; `preparedStatements` and `queryTimeoutMs` are deprecated and do nothing.
