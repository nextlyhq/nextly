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

A save whose process stops part way no longer holds its content for good on PostgreSQL. Every transaction opened through REST, the admin, plugin routes and the Direct API is now held to two bounds the database enforces: it is ended after 30 s with no statement running (the save answers "cancelled, nothing was saved"), and a statement waits for another save's lock at most 40 s (answered `DATABASE_BUSY` with a retry hint). Before, a save stopped mid-transaction (a serverless instance paused after its response, for example) kept its locks, and every later save of the same content waited behind it. Change or turn off either bound with `db.transactionBounds` (`0` turns one off). MySQL bounds the lock wait the same way; SQLite is unchanged. The CLI's `nextly migrate` and `nextly db:sync` are not held to these bounds. Waiting for Nextly's start from inside an open transaction is now refused in development and tests, and logged once in production.
