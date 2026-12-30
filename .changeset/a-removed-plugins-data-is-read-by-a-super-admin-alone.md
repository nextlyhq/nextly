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

A removed plugin's collections and Singles can be read only by a super-admin. When a plugin leaves the configuration, its access rules leave with it, so the rows it kept are no longer judged by anything it wrote: a role, an API key or a visitor holding their read permission could otherwise read what the plugin kept closed. Every way in now refuses such a read, list or count to everyone but a super-admin, including REST, the Direct API, a relationship's populated rows, plugin services and the schema list. A super-admin can still read the data to export it. A caller who holds the permission is answered with 409 `ENTITY_REMOVED_FROM_CODE`, naming the plugin and saying to add it back. Anyone else gets the usual refusal, so the plugin is not named to them. Adding the plugin back makes the data readable as before. Writes stay refused to everyone, as before.
