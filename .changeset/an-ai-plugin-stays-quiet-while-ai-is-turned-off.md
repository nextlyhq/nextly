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
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/mcp": patch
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

With AI turned off, by `NEXTLY_AI=off` where the site is deployed or `ai: "off"` in its Nextly config, a site whose config lists a plugin that provides AI, such as `@nextlyhq/plugin-ai`, now starts and builds instead of stopping. The plugin stays quiet: none of its start-up or request code runs, so its pages, tasks, routes and requests are off, and its permissions are kept but not enforced. What it declares to keep the schema still applies, so its settings and its tables are kept as they were, and turning AI back on brings it back with everything it had. A plugin that needs AI, with `ai` in its `requires`, no longer stops the start either: it stays quiet too, turned off as a plugin the config turns off is, with its own `setup` still run so its schema stays. One line in the start's log says AI is turned off, naming the setting and each plugin that stays quiet.

A plugin that provides AI can no longer have a `setup` function, with AI on or off: the start refuses it and asks for what `setup` adds to be declared in `contributes`, so the plugin's schema stays the same while it is quiet.
