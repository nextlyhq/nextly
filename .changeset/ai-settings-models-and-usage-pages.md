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

`@nextlyhq/plugin-ai` adds Settings › AI › Models and Usage to the admin, for people who manage AI settings, from its new `@nextlyhq/plugin-ai/admin` entry. Models shows whether AI works and runs Test my key, lists each provider with where its key comes from (never the key) and the warnings that apply, saves, replaces or removes a key saved here, and sets each role's model and fallback; "Add provider" is a guide to the line that adds a provider to `nextly.config.ts`. Usage shows the month's estimated cost and the site budget's meter, the notices at 80% and 100%, the budgets for the site, each person and each task, the cost by task, person, model or provider with its CSV, and the prices behind the estimates.

An OpenAI-compatible provider at a plain http address off this machine now carries a warning that content travels to it unencrypted. Saving the AI budgets or prices is recorded in the activity log, and a change of the providers in the config is recorded once, at the first start that sees it, by name and kind.
