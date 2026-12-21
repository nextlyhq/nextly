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

A deploy no longer hangs on the page builder's address claims. `nextly migrate` and `nextly plugins install` boot the site only to run plugin hooks, and they now skip the start-up passes over the address store; the next start that serves runs them. A pass that waited on something it would not get kept a database transaction open with the claims locked, every other build and start queued behind it, and the command waited for it without end. Every pass transaction is now bounded on PostgreSQL: 5 s idle, and 10 s waiting for a lock in a start that serves. A build waits for a lock as long as the build holding it keeps working, so a slow pass against a distant database never fails another build's. The database itself keeps these bounds, so they also end a transaction whose process has stopped running, such as a serverless function frozen after its response. A shutdown waits for the passes at most 10 s.

A `next build` whose passes cannot settle the claims, for example because another build holds them, tries once more and then fails with a message naming what was held, instead of prerendering addresses that would answer not found. On PostgreSQL, a transaction whose session is ended (by a timeout set on the database, or by an operator) now fails, where it could end the process. Plugins can read what a start began for from `ctx.startPurpose`: `serve`, `build` or `plugin-hooks`.
