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

The Content panel and the command palette bring back the entries and Singles you opened last, on any device.

- Each entry or Single you open in its editor becomes your most recent, kept on the server with your last 20. The Content panel shows "Recent" with your last three, newest first, by title; the command palette lists "Recently visited", your last five, before you type. Picking one opens it where its collection opens entries, and records it again.
- Items you may no longer read, and deleted ones, never show, titles included. Deleting an entry, a collection or a Single deletes everyone's records of it; deleting a person deletes theirs.
- New routes: `GET /admin/api/me/recent` (your newest items you may read, `?limit=` 1 to 20, 5 by default) and `POST /admin/api/me/recent` (records an open). Both answer only the signed-in person; an API key is refused.
- New core table `nextly_recent_items`, on PostgreSQL, MySQL and SQLite: run `nextly migrate` to create it. Until then nothing is recorded and Recent stays hidden.
