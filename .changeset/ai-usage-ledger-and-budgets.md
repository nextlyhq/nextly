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

`@nextlyhq/plugin-ai` now records each AI run in a usage ledger, and can hold a site's AI spending to monthly budgets. A run's row says what ran, on which model, the tokens it used, its estimated cost, who it was for, how it started and how it ended, and holds no prompt, content or answer. Rows are kept for 13 full months and then rolled into monthly totals. People who may manage the AI settings can read a month's usage by task, person, model and provider, or download it as CSV, set a monthly budget for the site, for each person and for a task, and set their own prices over the price list the package ships. A run that would take a budget past its limit is refused with `AI_BUDGET_USED_UP` before anything is sent, a run a budget applies to whose model has no price is refused with `AI_MODEL_NOT_PRICED`, and they are told in the Inbox's Alerts when a budget reaches 80% and 100%. No budget is set by default, and every amount is an estimate.

A budget check reads the month's running spend for the site, the person and the task, kept with each ledger row in a new `ai__spend` table, rather than adding up the month's runs; run `nextly migrate` to create it. Core's AI usage event now carries each run's estimated cost. Embeddings are held to the same budgets and recorded in the ledger as the package's own task `embedding`, and a refusal for a used-up budget answers with `Retry-After`. A plugin whose AI task's name is longer than 100 characters is now refused when the site starts, as the usage ledger keeps a task's name in 100 characters.
