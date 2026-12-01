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
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/mcp": patch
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

The admin no longer lists a plugin's internal collections. The Content panel, the Content page, the command palette and the dashboard's Content card now read the signed-in reader's content types from one new read, `GET /api/admin-meta/content-menu`. It answers every collection and Single the reader may read and leaves out the ones the site or a plugin declares `internal: true`. Collections like the Forms plugin's "Submission sends", "Submission resends" and "Form uploads" no longer appear, and every place counts the same set. The command palette and the dashboard's New button offer to create entries only in the types the Content menu lists.

The general collection and Single lists (`/api/collections`, `/api/singles`) are unchanged and still answer internal collections to readers allowed to read them.
