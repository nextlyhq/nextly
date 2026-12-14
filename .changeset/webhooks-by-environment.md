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

A local site, and a staging site such as a Vercel preview, no longer call other systems through webhooks (`@experimental`). A local site sends no webhook delivery and records each as "Not sent: webhooks are off on local sites". A staging site sends a webhook only once a person who may change settings turns on its "Send from this staging site" switch on the webhook's page, and records the others as not sent; every webhook starts off, and the switch can be changed only on a staging site, so a copy of a production database sends nothing until someone chooses. Production sends as before. Send test follows the same rule and says why a test was not sent. Each change of the switch is in the activity log. `nextly migrate` adds the switch, off, to every webhook an installation holds; until it runs, a staging site sends no webhook. On upgrade, a site run with `next dev` on a database on its own machine is `local`, so its webhooks stop sending.
