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

A PostgreSQL connection cut while a client is checked out fails, at most, the work using it, never the process. The connect-time check and the connection check now listen for the client's `error` event as every other checkout does, and a connection that breaks under a statement is reported as a connection error (`kind: "connection"`) rather than an unknown one. A connection that ends with no error code now counts as Nextly being unavailable too (`isNextlyUnavailable`), as one that ends with a code already did. A REST request whose connection is cut still answers with an internal error.

The database limit store's sweep can now run where a serverless host allows it. `rateLimit.sweep` chooses who removes expired entries: `"timer"` (the default, as before), `"jobs"` (each job runner pass, whether the `/api/jobs/run` route or your own call to `runJobsPass` starts it), or `"app"` (the app, through the new, experimental `nextly.rateLimit.sweep()`). A sweep that fails because the database was away is logged once, at `info`, until one succeeds.
