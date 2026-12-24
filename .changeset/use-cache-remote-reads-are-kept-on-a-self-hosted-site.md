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
"@nextlyhq/plugin-ai": patch
"@nextlyhq/plugin-accounts": patch
---

A `"use cache: remote"` read on a self-hosted site (`next start`) is now cached. Next.js served the remote kind through a handler of its own unless `cacheHandlers.remote` named another, and with the `cacheMaxMemorySize: 0` Nextly's handlers need, that handler kept nothing, so every such read rendered afresh. Nextly's `"use cache"` handler now serves it too, in each instance's memory with expiries shared through the database, whenever it serves `cacheHandlers.default` and neither the app nor the host has set a remote handler. A `cacheHandlers.remote` of the app's own, and a host's remote cache such as Vercel's, stay in place. No config change is needed.
