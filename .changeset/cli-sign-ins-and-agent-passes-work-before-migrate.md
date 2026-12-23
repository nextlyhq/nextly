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

CLI sign-ins and agent passes work on a database `nextly migrate` has not yet brought up to this release. `nextly login` and its renewals, making an agent pass, every command door call made with one, the devices list and an approval request's caller check no longer fail with an unknown-column error there: the credential store reads and writes only the columns its table has. Only an AI-app pass, which needs the new columns, is refused until `nextly migrate` has run, with an error that says so. A server already running when `nextly migrate` adds the columns reads them within a minute, and at once before it ends a connection's passes or makes a pass that needs them. Any other column missing from the table refuses every CLI sign-in and agent pass with the same error, rather than being read as empty.
