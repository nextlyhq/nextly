---
"nextly": patch
"@nextlyhq/mcp": patch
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
---

With AI turned off (`NEXTLY_AI=off`, or `ai: "off"` in the Nextly config), a site whose plugins include one that provides AI, such as `@nextlyhq/ai`, no longer starts: the error names the plugin and the switch, and it comes before the plugin's `setup` or `init` runs. A plugin's permission can now name the preset roles it is for in `presets`, Editor and Author included; each named role takes it as its own meaning allows, and the grants hold when the plugin is added later or the site upgrades.

Behaviour changes:

- A plugin permission that already lists preset roles in `presets`, such as `["admin", "editor", "author", "viewer"]`, now grants Editor, and Author except `manage`, at the next seeding. Before, `presets` only narrowed, so naming Editor or Author added nothing. No first-party plugin is affected.
- A plugin permission on a collection's resource, where the collection is closed and wasn't kept open from before collections were closed by default, no longer reaches Admin when its `presets` are `["admin"]`. The same permission without `presets` still does.
- A site with `NEXTLY_AI=off` (or `ai: "off"`) whose config still lists a plugin that provides AI, such as `@nextlyhq/ai`, now refuses to start, even when the plugin is turned off with `enabled: false`. So do CLI commands that load the config, `nextly migrate` included. Remove the plugin from `plugins`, or turn AI back on.
