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

On MariaDB and TiDB, a shared row lock is asked for in words the server accepts. Both reject `SELECT ... FOR SHARE` as a syntax error, and from 0.0.2-alpha.81 on every create, update, delete and publish of a collection entry asks for one, so on those servers it failed. The MySQL adapter now sends `LOCK IN SHARE MODE` to MariaDB, which is the same lock, and `FOR UPDATE` to TiDB, which has no shared lock by default. The same goes for the check that keeps the last super-admin, a version's marks, a plugin's `holdEntryInTransaction` and `holdCollectionInTransaction`, `lock("share")` in `ctx.db`, and a statement of your own that ends in `FOR SHARE`.

On TiDB the lock is exclusive, so writes to one collection wait for each other. MySQL 8, Aurora MySQL, Vitess, PostgreSQL and SQLite are asked as before.

Creating or changing a collection's tables on MariaDB isn't possible yet.
