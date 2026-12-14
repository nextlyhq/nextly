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

Plugins can now say how their own data goes into an archive and comes back out of one, through `contributes.archive` (experimental, typed by new `@nextlyhq/plugin-sdk` types): each of their own tables' rows a page at a time and back with the import's ids, each column's label (content, settings, personal, credential, secret or runtime), a natural key or "restores only onto this site" for a table whose ids are numbers, what they rebuild rather than archive, the labels of the columns they add to core's tables, the references their field types hold, and a rebuild once an import ends. Nothing a plugin does today changes, and nothing uses it yet: exports, backups and restores that call it come later, and will list a plugin that keeps tables of its own without declaring this as "not included".
