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

**MySQL upgrades migrate again without a new migration file first.** A project whose newest migration snapshot predates recorded column collations had `nextly migrate`, `nextly migrate:check` and the production start step refused with `SCHEMA_DRIFT` ("change_column_collation <table>.slug (table default -> utf8mb4_0900_bin)") after an upgrade, although its configuration had not changed. Each of them now gives a notice ("Column collations not recorded yet in a migration") and carries on, as for settings and permissions such a snapshot never recorded. The slug keeps comparing as it did until `nextly migrate:create` writes the move in its next migration, unchanged. A collation a snapshot does record is compared as before.

On an earlier alpha, run `nextly migrate:create` and commit the file it writes, then run `nextly migrate`.
