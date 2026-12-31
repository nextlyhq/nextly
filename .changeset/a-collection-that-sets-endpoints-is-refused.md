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

A collection that sets `endpoints` is now refused, naming the collection and pointing to the supported way. No route ever served these handlers, so a request to their path was answered as if they were not there. An app that declares such a collection with `defineCollection()` no longer starts, and every `nextly` command refuses the configuration. The option is gone from the collection config type, so the type check reports it too. `CustomEndpoint` and `HttpMethod` stay exported, marked deprecated. To migrate, remove `endpoints` and add the route to your app as a Next.js route handler that reads and writes the collection through the Direct API as the signed-in caller: https://nextlyhq.com/docs/configuration/collections#endpoints.
