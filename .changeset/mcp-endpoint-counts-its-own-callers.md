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

The MCP endpoint counts an agent's calls itself: 300 reads and 300 changes a minute for one API key or signed-in person. Connecting and listing the tools count as nothing, and none of it is taken from a signed-in person's REST budget. Past the limit a call answers with a tool error that says which limit was reached and when to try again, with `Retry-After`. A signed-in person may send 1,200 `POST` requests a minute, whatever they ask. An API key's own hourly limit (`apiKeys.rateLimit`) holds as before.

For plugin authors: a route can declare `rateLimit: "handler"` when its handler counts its callers with `ctx.limits` (experimental).
