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

"Load more" on Builders › Schema changes no longer skips a change. The next page used to start strictly before the last change's time, so another change written in the same millisecond (a `db:sync` writes several at once), or on PostgreSQL within it, was never shown. The journal is now ordered by time, then id, both newest first, and `GET /api/schema/journal` takes `beforeId`, the id of the last change shown, with `before`: the next page starts after that change, compared at the time the database stored for it, so every change appears exactly once on all three databases while the last change shown is still there when the next page is read.

A caller sending `before` alone is answered by time, as before. A `beforeId` that is empty, longer than any change's id, or sent without `before` is refused with a 400 validation error. Should the change a cursor names be gone by the time the next page is read, the page is placed by `before` alone, as before.
