---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
---

A plugin can now say where it shows in the admin, so the Plugins screen can say it before the plugin is installed (experimental).

- **In its declaration.** The `nextly` key of a plugin's package.json takes an optional `admin` block: the admin pages it adds and the place each appears in the menus (`standalone`, `collections`, `singles`, `users`, `settings` or `none`), its main page and its settings page, its icon, the tint of the tile its icon sits on, and the page that holds its setup. It keeps declaration format 1. `checkPluginPackageDeclaration` compares each of these with the plugin's code and names each difference: a page declared but not registered, a page registered but not declared, a page in another place, and a main, settings or setup page, icon or tint that differs.
- **Tile tints.** A tint is one of eight names, `blue`, `teal`, `green`, `amber`, `rust`, `rose`, `violet` or `slate`, never a colour. Each is an admin colour token for light and dark (`--nx-tint-<name>-bg` and `--nx-tint-<name>-fg`), with the icon at 3:1 or more on its tile in both. Any other value is refused by the declaration, and a plugin that names none is drawn in slate. In code, a plugin names it as `admin.appearance.tint`, beside its `icon`. The rail's icons stay one colour.
- **Setup.** A plugin names its setup page and one of its own `GET` routes as `admin.setup: { page, progress }`. The route answers how many setup steps are done and how many there are, `{ done, total }`, built with `pluginSetupProgress` from `@nextlyhq/plugin-sdk`. The admin's plugin data carries the route's address, never the count, so starting the admin reads no plugin's state.
- **Nextly's own plugins.** SEO declares its pages in the main menu, its Overview as main and setup page, its Settings page, and a blue tile; it reports its setup progress from the Overview's checklist at `/overview/setup-progress`, with Manage SEO. Forms declares a green tile, Page Builder a violet one and MCP server a teal one, with their pages and places.
- **Removed.** The declaration's `liveSwitch` field is gone: nothing read it. A site still reads past it in an older declaration; `checkPluginPackageDeclaration` now refuses it.
