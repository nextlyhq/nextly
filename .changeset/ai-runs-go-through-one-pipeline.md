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

Every AI task's run now goes through one pipeline in @nextlyhq/plugin-ai, built from the description of the task Nextly hands it: the task's instructions and the site's content in separate parts, only the fields a task declares (never passwords, keys, tokens, people's email addresses, form submissions or fields on a new never-send list in the AI settings), no tools, a time limit on each try with at most two retries inside one deadline for the whole call, structured output where a task needs it, the answer handed back for Nextly to check against the task's shape, how many fields were left out on the run's usage event, and spans with no content where the site turns tracing on; runs that fail end with new `AI_*` error codes, each with its docs page.
