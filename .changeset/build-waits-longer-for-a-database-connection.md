---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/builder": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/mcp": patch
---

While `next build` prerenders pages, the PostgreSQL and MySQL adapters now wait up to 45 seconds for a free database connection on Vercel and elsewhere, where a build on Vercel waited 5 seconds. Next.js prerenders several pages at once on each build worker's small pool, so reads queued past 5 seconds and production builds on Vercel failed at random with `NEXTLY_POOL_WAIT_TIMEOUT` ("Waited 5000 ms for a database connection"). The pool keeps its size (3 connections on Vercel), functions serving requests keep the 5-second wait, and a database that refuses connections still fails the build with the database-unavailable error. The new `DB_POOL_CONNECTION_TIMEOUT` variable (milliseconds, at least 1000) sets the wait without code, like `pool.connectionTimeoutMs`, and replaces only that setting. A `staticGenerationMaxConcurrency` setting added to `next.config` to work around those failures should no longer be needed.
