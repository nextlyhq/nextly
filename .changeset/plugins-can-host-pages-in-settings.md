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

A plugin can host pages in the admin's Settings. It declares the Settings groups it hosts pages in (`contributes.admin.settingsGroups`) and the pages themselves (`contributes.admin.settingsPages`), each at `/admin/settings/<group>/<path>`. They are listed in the Settings menu under their group's heading, drawn in the one trail as Settings, the group, then the page, and reached through the rail's Settings entry and the phone menu, as core's settings pages are. A page's menu item and its route ask one permission. Groups are joined by id, so a plugin's pages join a group core or another plugin already has, after their own destinations. Both types are experimental and exported from `@nextlyhq/plugin-sdk` and `@nextlyhq/plugin-sdk/admin`.

The app refuses to start on a malformed group or page, a page in a group its own plugin does not declare, and two pages at one address. An address under a group no installed plugin hosts opens a page saying it needs a plugin that isn't installed, naming the plugin where the admin's plugin catalogue knows it.
