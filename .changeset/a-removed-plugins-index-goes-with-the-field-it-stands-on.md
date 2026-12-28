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

An index a plugin added on an app field's column, unique or not, now goes with that column when the app removes the field after the plugin is taken out of the config: the development push, `nextly migrate:create` and `nextly migrate` name it, with its plugin, in the data-loss consent, and a Schema Builder save's review asks about the field. A file `migrate:create` writes drops such an index first where its history does not record it, only where it stands, so the file runs on SQLite and on a database without it. On SQLite, which cannot drop a column an index stands on, `nextly migrate` runs such a removal only from a file `migrate:create` wrote and nobody edited since (its snapshot's hash shows it), and refuses any other before the first file runs, naming the index and the two ways out. A removed plugin's index that also stands on another column, a key from the plugin's own table into the column, a push rename that also changes the column's type, and a push rename of a column a partial index of the plugin's names, are refused before anything runs.
