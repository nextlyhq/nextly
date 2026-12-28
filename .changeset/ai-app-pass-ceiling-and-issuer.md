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

AI apps (experimental): a pass now records what its person allowed and which plugin issued it. `ctx.auth.aiAppPasses.beginConsent` requires `ceiling`: a level, `read` or `draft`, and, when the person named any, the only collections the app may work in. `check` answers it as `pass.ceiling`. A pass answers only to the plugin that began it, whichever plugin registers its audience at a later start.

`nextly_cli_credentials` gains two nullable columns, `ceiling` and `issued_by`, on PostgreSQL, MySQL and SQLite.

What to do: run `nextly migrate` on every existing database, SQLite included. Until then the command line keeps working and an AI app can't connect: the consent is refused with an error that names `nextly migrate`. Existing rows are kept as they are. A pass consented before this release is refused until its person connects the app again. A plugin that calls `beginConsent` passes `ceiling`. Before you go back to an earlier release, disconnect AI apps: it doesn't read these two columns.
