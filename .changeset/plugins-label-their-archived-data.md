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
"@nextlyhq/plugin-ai": patch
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

A plugin's `contributes.archive` (experimental) can now label everything it keeps, with the same six labels core uses: its own collections and Singles, field by field or whole, with fields that describe the site carried only in a backup and fields that hold another entry's id rewritten on import; its tables' rows by one column's value, and rows or whole tables carried in backups and never in exports; and its own settings keys, where a declared secret always stays secret and a key it labels nothing stays home, a setting of this site alone going only in its own backup. A table's `export` is told whether it is writing an export or a backup. A plugin collection it labels nothing in travels as content, as before. The site archive writer applies these labels to every entry, pending change and version it writes, through the same path the test kit uses. Plugin authors can test all of it with the new experimental `archiveTestKit` and `findSeededSecrets` from `@nextlyhq/plugin-sdk/testing`.
