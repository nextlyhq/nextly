---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/mcp": patch
---

A site that starts held, its deploy disagreeing with its database's stamp (a copy of production started as staging, a Vercel preview on production's database, production's database under another Vercel project), keeps its email and webhook deliveries unsent: every email it sends or queues is kept unsent with the state "held", and every webhook delivery waits with the status and reason "held". On a copy, what the copy brought with it waiting is held at start; on the stamped database itself, what production left waiting is left to production. A restart keeps it held; only adopting or a deploy that agrees with the stamp ends it, and nothing held is sent then. Every signed-in admin sees a page-wide banner naming the stamp and the deploy and counting what waits, `GET /api/environment/held` answers it, and System health shows held as a problem.
