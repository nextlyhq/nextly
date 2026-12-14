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

Adds `@nextlyhq/plugin-ai` (`@experimental`): AI for a site as one entry in the Nextly config's `plugins`, `ai({ providers, roles })`. It supports OpenAI, Anthropic, Google, Mistral, Azure OpenAI, Amazon Bedrock, Vercel AI Gateway and any OpenAI-compatible service by its address, lets several providers serve different model roles, and sends requests only to the providers the owner configured, through Nextly's plugin transport, with their hosts declared as the plugin's outbound hosts; a cloud provider's address must be https, and a model on the same machine works while the site runs in development. Each provider's key comes from its usual environment variable, or the one `apiKeyEnv` names. The package registers the "Use AI", "Run bulk AI jobs" and "Manage AI settings" permissions, and its tables arrive through `nextly migrate`; removing it keeps them. In this version a plugin's AI task isn't run yet: its run is refused until the task pipeline arrives.
