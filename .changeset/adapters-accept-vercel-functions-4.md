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
"@nextlyhq/storage-uploadthing": patch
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

The PostgreSQL and MySQL adapters accept `@vercel/functions` 4 as their optional peer, beside 2.2.8 and later and 3. Its 4.0.0 changes nothing the adapters use except the Node.js minimum, 22, which Nextly already requires.

From 3.12, `attachDatabasePool` keeps a PostgreSQL function alive for the request that took each connection, noted when the pool's `connect` hands it out, rather than for whichever request is current when the connection is released. The adapter's pool hands out every connection through that `connect`, so this works unchanged; the adapters' own test now takes a connection through the pool and releases it, which holds on 3.10, 3.12 and 4.0.
