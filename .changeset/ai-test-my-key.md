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
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-ai": patch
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

`nextly ai test`, and `POST /test` in `@nextlyhq/plugin-ai`'s AI settings routes, check in plain words whether AI works on a site: each configured provider's key, and each mapped role's model with the smallest request that proves it (a tiny structured reply for `fast` and `writer`, a tiny bundled image for `vision`, a short text for `embedding`), each role's fallback on a line of its own. The `image` role is checked against the provider's list of models, and shown as not tested where it can't be, so no image is made. Each line is passed, failed or not tested, with the model, the time taken and the estimated cost, and a failure says why and what to do, with an error code and its docs page, never the key: a key refused, missing or no longer readable since the site secret changed, an unknown model, no access to it, a rate limit, an account with no credit, no structured output, a vision model that didn't name the colour of the image it was sent, an address that can't be reached. Each check is held to the monthly budgets like any AI run and recorded in the usage ledger as `@nextlyhq/plugin-ai/test`, and a model that passes loses its untested mark in the AI settings, for the role it passed alone.

Both need "Manage AI settings". `nextly ai test` acts as the local owner on a database on your machine, ends with 0 when no check failed, 2 when any did or the run was refused, and 1 when it couldn't run, and gives the same report with `--json`. Core's AI contract gains an optional `test` on the provider, its report types, and `nextly.ai.test()`, which refuses a caller who may not manage AI's settings before the provider is asked.
