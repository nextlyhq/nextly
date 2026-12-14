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
"@nextlyhq/plugin-ai": patch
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

A `nextly` command that opens a SQLite file another connection holds now ends with `DATABASE_FILE_BUSY`, naming the database as busy and saying to let the other process finish and run the command again. It used to end with `DATABASE_UNREACHABLE` and advice to check the database's host, port, user and password. This holds for real runs and dry runs, and the exit status is 1, as before. PostgreSQL and MySQL are unchanged.

A `nextly` command no longer switches a SQLite file to WAL when it opens it. The file keeps the journal mode the app chose: before, any real run left a file the app kept out of WAL in WAL for good. The switch also needed the file to itself, so a command run while the app held a read or an uncommitted write was refused; it now goes through. A database file a command creates stays in SQLite's default mode until the app's first start switches it, as the app does by default.
