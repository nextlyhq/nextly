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

Every tool call an agent makes at a site's MCP endpoint is recorded in the activity log, reads and refused calls included: the person or key it was made for, the AI app and its connection where there is one, the tool, the names of the inputs it sent, the collection and entry it named, how it ended and the request ID the caller was given. A record never holds what an input held, and an input the tool doesn't have is only counted. What a call read is kept for 30 days, what it changed as long as any change. Requests without a valid credential leave no record.

With sign-in for AI apps, the Activity log's Agents filter narrows to one AI app or to one connection. A record's details link the entry the call was about, and the dashboard's Team activity card leaves out what agents read.

Each answer of the endpoint carries its request ID as `x-request-id`, and a call that names a trace goes on in the site's own OpenTelemetry traces.

For plugins, both `@experimental`: a route that serves tools to agents records their calls with `ctx.recordToolCall`, and `ctx.auth.aiAppPasses.credentialIds` answers the ids a plugin's connections go by in the activity log.
