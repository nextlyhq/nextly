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

The MCP endpoint takes an AI app's own token and makes each of its calls as the person who allowed it. A call may do the least of what that person may do now, what they allowed the app, and what the site's AI access allows now, and all three are read again for every call. An app reads, and submits for review, inside the collections and Singles it was allowed, and isn't told which people or roles a review names. What it submits is recorded as the person's, with the app named beside them. It comes with sign-in for AI apps, on a site that lists the plugin in `auth.aiAppPassPlugins`. Sign-in isn't served in this version, so the endpoint answers API keys and signed-in people as it does today.

At Read only, the MCP endpoint takes no change from an API key made for an agent: `submit_for_review` answers `AI_ACCESS_LEVEL_EXCEEDED`, and the key reads as before. Other API keys keep their own permissions at every level.
