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

After an upgrade, a development database gets the tables and columns the new version adds to Nextly's own tables. The next start of `next dev` adds them and says so in one line, and so does `nextly db:sync`, on PostgreSQL, MySQL and SQLite, with or without migration files. Your content stays as it is, and no column is removed.

Before, a project without migration files kept the old tables: the start warned and named `nextly migrate`, which refused such a project, `db:sync` said "completed" with columns still missing, and background jobs failed.

`nextly db:sync` now exits with code 1 and `CORE_TABLES_NOT_RECONCILED`, naming each table and column, when it can't bring them up to date. A start that can't warns once, with the reason, and goes on. The start-up warning about missing columns also shows every column name; some appeared as `[redacted]`. Production is unchanged: run `nextly migrate`.

On a database stamped `production` or `staging`, a start and `db:sync` only add. Where the new version would also change a column's type, make one required or make a value unique, they change nothing and name each change, since a site still running the earlier version there could break. They also leave the rows that version reads, such as a webhook address stored readable, and say how many. `nextly db:sync --production-database` makes the changes on your own development database.
