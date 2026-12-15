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
"@nextlyhq/plugin-ai": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/builder": patch
"@nextlyhq/module-specifiers": patch
---

A plugin's admin page or menu item can be for several kinds of user: its `requiredPermission` takes one permission, as before, or a list of which any one is enough. The menu shows the item, and the page opens, for someone holding any of them, and for no one else. An empty list, or anything that isn't a permission slug, alone or in a list, stops the app from starting, with a message naming the item or page. That includes an empty text, which used to let everyone in: leave `requiredPermission` out for that. Code that reads `requiredPermission` from a `PluginMenuItem` or `PluginAdminPage` now gets a string or a list.

The Page Builder's panel has one **Settings** item, for people who manage the site and people who change its design, and no separate **Fonts** item. Each still sees only the tabs that are theirs. Someone who may do neither is refused the page. The links to Settings for changing the site's header or footer show only to people who manage the site. A saved link to the Fonts page opens Settings on its Fonts tab.
