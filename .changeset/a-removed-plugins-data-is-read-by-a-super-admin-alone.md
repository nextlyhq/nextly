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

A removed plugin's collections and Singles can be read only by a super-admin. When a plugin leaves the configuration, its access rules leave with it, so nothing it wrote judges the rows it kept. Every way in refuses a read, list or count of them to everyone else: REST, the Direct API, a relationship's populated rows, plugin services, the entity readers, the schema list, the dashboard and the workspace. Where a removed plugin's entity shares its slug with a live one of the other kind, answers that name each slug once (the dashboard, the workspace's capabilities, the Activity log) leave that slug out for everyone but a super-admin. A super-admin can read the data to export it. A caller who holds the read permission is answered with 409 `ENTITY_REMOVED_FROM_CODE`, naming the plugin and saying to add it back; anyone else gets the usual refusal, which names no plugin. Adding the plugin back makes the data readable by its own rules. Writes to it are refused to everyone.
