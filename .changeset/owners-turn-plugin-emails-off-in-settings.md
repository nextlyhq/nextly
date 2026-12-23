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

Settings has a Plugin emails page, at `/admin/settings/plugin-emails`, for the site's owners (super admins): every email a plugin may send them, one card per plugin, each with what happens, why owners must know and how many may go in a day, and a switch that turns it off or back on at once for every owner. Only owners see it in the Settings panel and the command palette, and its route refuses anyone else, whatever grants they hold. A Settings destination and a route can now be marked owners only (`superAdminOnly`), and plugins can no longer host a Settings group at `plugin-emails`. On a production build, the plugin emails list now reads the declarations the site's start checked, where it read none before, so every declared email is listed and can be turned off.
