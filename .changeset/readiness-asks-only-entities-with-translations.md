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

A start, and every read of a collection or Single with no translatable field, no longer asks the database whether that entity has a translations table.

Every installation keeps translatable fields per language, so every entity counted as "per language". As a result:

- the readiness warm-up at start asked about every collection and Single, the page builder's and the form builder's bookkeeping collections included;
- every version read asked the same of the entity it read.

An entity with no translatable field never has that table, and a missing table is never remembered, so the question was asked again every time. On PostgreSQL that was a probe statement for each such entity at every start, and one on every read of it.

Both now ask only about entities that have a translations table (`hasTranslationsTable`), which is decided the way the migration derives the table: a translatable field, or a repeater or group that keeps translations inside.
