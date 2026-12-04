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

A background job or webhook delivery that fails for good now alerts the people who can fix it. A failed job tells every super admin and everyone who may manage background jobs, naming the job and the first line of its error with credentials taken out, grouped by kind and linked to the Background Jobs screen filtered to that kind's failed jobs; the screen now opens filtered to a `?slug=` and `?status=` it is linked with. It is fixed when later work under the same dedupe key finishes, or once the failed job is pruned. A failed delivery tells every super admin and everyone who may manage webhooks, naming only the address's host and why it will not be retried, grouped by host and linked to the webhook's deliveries. It is fixed when a later delivery to the webhook arrives, or when the webhook is turned off or deleted; asking for a delivery to be sent again fixes its alert, and a new failure raises a new one.
