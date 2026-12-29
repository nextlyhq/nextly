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

A plugin's test can now apply the plugin's own migration modules and start on what they made, as an install's upgrade does. `applyPluginMigrations` (from `@nextlyhq/plugin-sdk/testing` and `nextly/testing`) applies them through the runner `nextly migrate` uses: all of them, or up to and including a named module, and on a later call only the rest. `createTestNextly`'s new `pluginMigrations` option lays the database down that way, then starts as production starts, with the development push off. A plugin whose declared schema version is ahead of its applied modules is refused with `PLUGIN_SCHEMA_BEHIND`, as an install's start refuses it. Both are experimental, and `createTestNextly` behaves as before without the option.
