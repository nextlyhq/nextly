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

`nextly plugins search [words]` lists Nextly's own plugins, Official and Labs, from the catalogue that ships with your version of Nextly, each with its tier, its one line and whether it fits your site: your Nextly version, your database, and the plugins your config already has. Plugins that don't fit are left out unless you add `--all`, which lists them with the reasons. `--json` gives the same list as one document, each plugin with the command that adds it. The search never reaches the npm registry, so it answers the same offline. Plugins made by other people aren't listed yet; add one by its full package name.

The SEO, Forms, Page Builder and MCP plugins now declare in their package.json what they need (the Nextly versions, databases and plugins they work with, and what they add), as the AI plugin already did, so the catalogue can say whether each fits.
