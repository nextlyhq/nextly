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

A plugin that declares a table none of its own migration modules creates is refused before any plugin module runs: by `nextly migrate`, its dry run and `nextly plugins install`. The refusal names the plugin and the table, and says what to do as the plugin's author and as somebody who uses it. A production start that runs its own migrations goes on and logs the missing table as an error; a development start, which creates the table itself, warns. Before, the run applied the plugin's other modules and then failed part of the way, or a module that reached for the table failed with the database's own error, or a production start came up with the table missing and said nothing. Where the database has the table already, every command and start goes on with a warning. A table one module creates and a later one renames to the declared name counts as made.
