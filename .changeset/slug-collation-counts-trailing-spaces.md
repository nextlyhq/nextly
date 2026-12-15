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

On MySQL, a `slug` column now compares by a collation that also counts trailing spaces, so `tail` and `tail ` are two addresses, each opening its own entry, as on PostgreSQL and SQLite. The previous release declared `utf8mb4_bin`, which ignores trailing spaces when it compares: a database holding both `tail` and `tail ` could not upgrade, stopping with `Duplicate entry 'tail '`. Nothing was lost, but the upgrade could not finish until someone edited one of the two addresses.

The collation is the server's own exact one, asked of the server when the adapter connects: `utf8mb4_0900_bin` on MySQL 8.0.17 and later, Aurora MySQL 3, PlanetScale and Vitess, and TiDB 7.4 and later; `utf8mb4_nopad_bin` on MariaDB. New tables, the Schema Builder's tables and new translations tables are created with it. An existing slug column, whether under the server's default collation or the previous release's `utf8mb4_bin`, is moved to it once by the next schema apply or by the next `nextly migrate:create` file (with a DOWN back to what it had), its stored values unchanged; the apply after that changes nothing.

On a server whose only exact collation is `utf8mb4_bin` (MySQL 8.0.0 to 8.0.16, TiDB before 7.4), the apply first looks for stored addresses that would become one there. If it finds any, it changes nothing and names the table and the addresses, so you can edit one of each pair and apply again. No address is cut or rewritten.

A migration file names the collation of the server `nextly migrate:create` reached, or `utf8mb4_0900_bin` where it reached none. `nextly migrate` refuses a pending file naming an exact collation that isn't the connected server's own before running anything, and names the one to use.

`getCapabilities().exactCollation` on the MySQL adapter (experimental) reports the collation and whether it ignores trailing spaces.
