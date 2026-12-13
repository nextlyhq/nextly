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
"@nextlyhq/mcp": patch
---

Some `nextly` commands now take the names the command list gives them, and run through the same path as the rest of the list: `nextly events list` (was `events report`), and `nextly webhooks prune` (was `webhooks:prune`). `nextly events abandon` and `nextly telemetry status|enable|disable|reset` keep their names. The old names keep working, hidden from help, and print one line on standard error naming the new command and the release from which the old name may stop working. Each of these commands takes `--json`, writing one document to standard output; `nextly events list` prints a table with a count, and pages with `--limit` and `--after`. A command from the list that only reads, such as `nextly events list`, opens the database read-only and changes nothing at all: it no longer makes a SQLite file that is not there, and its start no longer syncs the schema in development. `nextly telemetry` still works outside any project, with no configuration and no database, and still sends no usage data.
