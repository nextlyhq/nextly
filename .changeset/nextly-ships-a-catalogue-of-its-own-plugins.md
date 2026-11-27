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
---

Nextly ships a catalogue of its own plugins: SEO, Forms, Page Builder and MCP, each with a short name (`seo`, `forms`, `page-builder`, `mcp`). A short name is looked up only in that catalogue, never on npm, so a package someone published under the same word cannot stand in for Nextly's plugin, and a short name it does not hold is refused with `PLUGIN_SHORT_NAME_UNKNOWN`. Every plugin has a tier read from its package name alone: "Official" for `@nextlyhq/plugin-*`, "Labs · Experimental" for `@nextly-labs/*`, and "Community · not reviewed by Nextly" for any other package. A community package named like one of Nextly's plugins, or published under a scope near Nextly's, is called out with the plugin it resembles. `nextly plugins add` and the admin's Plugins screen read the catalogue as they adopt it.
