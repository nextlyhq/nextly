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

A plugin taken out of the configuration keeps what it added on every road that reads the migration history (`migrate:create`, `migrate:check`, `nextly migrate` and a Schema Builder save). Its own collections keep their tables as the history recorded them, with what its schema hooks and the app's added there and the storage of its own field types. A field of its type on an app collection, existing or new, is refused before anything is written, naming the field and the type, rather than stored as text. Its columns, indexes, foreign keys and checks on an app's or a core table are kept too: every snapshot now records which plugin added each of them, in a new optional `owners` field that older readers ignore. A history written before that field keeps nothing on its word, as before. A CLI older than this release writes snapshots without the field, so upgrade the CLI on every machine that writes migrations.
