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

A plugin may declare a longer time limit for its outbound requests in its manifest, beside its hosts: `capabilities.net: { outbound: [...], timeoutSeconds: 120 }`, a whole number of seconds from 1 to 300. Without it, `ctx.fetch` still stops a request at 30 seconds, redirects included, and the caller's own abort signal still ends one sooner. A limit outside 1 to 300, or one declared without `net.outbound`, stops the start, naming the plugin (`invalid-outbound-timeout`). The limit shows in `nextly plugins info` beside the hosts, a package declaration may say it under `access.timeoutSeconds`, and the declaration check names a definition and a declaration that give different limits, as it names a host only one of them lists. The host's own function limit still applies whatever a plugin declares.
