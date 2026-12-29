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

The MCP plugin holds the first parts of AI apps signing in with OAuth (`@experimental`): the rules a client ID and a return address are held to, a table of the AI apps a site knows (`mcp__apps`), and adding an app that publishes no client metadata document by hand, by a person who holds "Manage AI access". No sign-in is served yet, and a site is given nothing of it before: the plugin adds no table, no migration and no address, so there is nothing to run when you upgrade. Return addresses are https, or http to this computer (`127.0.0.1`, `[::1]` or `localhost`, on any port); app links such as `cursor://` are refused for now. The MCP docs say how it will work, and what the table doesn't check.
