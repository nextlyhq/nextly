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

Every AI task a plugin declares is an operation of the site (experimental): `ai.tasks.<plugin>.<task>` runs it once, and `ai.jobs.<plugin>.<task>` over many entries, for a script or a coding agent through the site's command door. Each runs with the site's own AI key, under "Use AI" and "Run bulk AI jobs" and the monthly budgets. A dry run gives the estimate and sends nothing, a run answers the estimate and the cost, and a job starts only once its estimate is given back. `ai.suggestions.list`, `accept` and `dismiss` decide on what AI suggests; only a person accepts. AI apps are offered none of them. On the command line, a run that an AI budget refused ends with exit code 2. For plugin authors, `contributes.aiTaskOperations` and `context.aiCaller` are for the plugin that provides AI alone, and an operation's `plan` is told by `context.dryRun` that only the plan is asked for.
