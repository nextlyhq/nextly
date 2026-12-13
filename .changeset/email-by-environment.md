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
"@nextlyhq/mcp": patch
---

A local site, and a staging site such as a Vercel preview, no longer email real people (`@experimental`). A local site writes every email to the log, whatever provider is set up, and Email › Activity shows it as "Written to the log (local site)". A staging site sends every email, staff's own included, through its provider to one test inbox, addressed to it alone with the intended recipients named at the top of the message, and writes to the log while no test inbox is set. Production sends as before. Email › Sending and every test send, a provider's test included, say which rule applies. On upgrade, a site run with `next dev` on a database on its own machine is `local`, so email Mailpit used to catch there is now written to the server log; a config setting that changes an environment's email for one site comes in a later release. Sites booted by `createTestNextly` are production unless the test sets `NEXTLY_ENV` before the boot.
