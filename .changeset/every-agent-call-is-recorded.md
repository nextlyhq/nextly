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

Tool calls at a site's MCP endpoint are recorded in the activity log, reads and refused calls as well as changes: the person or key a call was made for, the AI app and its connection where there is one, the tool, the names of the inputs it sent, the collection and entry it named, how it ended and the request ID its answer carries as `x-request-id`. A record never holds what an input held, and an input the tool doesn't have is only counted. It names an entry, or its collection, only to a person who may read it. A record of a read is kept for 30 days, one of a change as long as any change. A call that was done or failed is recorded on its own, however many there are. Of refused calls, up to 30 a minute are recorded one by one for each connection, API key or signed-in person, a request refused whole at a limit once a minute for each tool, and one record a minute says how many more there were.

With sign-in for AI apps, the Activity log's Agents filter narrows to one AI app or to one connection. A record's details link the entry the call was about, and the dashboard's Team activity card leaves out what agents read.

Where a site registers an OpenTelemetry tracer, a call to a tool is a span named for the tool in the request's trace, linked to the caller's own where the call names one.

For plugins, both `@experimental`: a route that serves tools to agents records their calls with `ctx.recordToolCall`, and `ctx.auth.aiAppPasses.credentialIds` answers the ids a plugin's connections go by in the activity log.
