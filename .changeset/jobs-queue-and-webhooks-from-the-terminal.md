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

`nextly jobs` reads the site's job queue beside long runs: `jobs list` shows both, each with its kind (`run` or `job`), on one cursor, and `jobs get` and `jobs cancel` take a queued job's id. `nextly jobs retry <id>` queues a failed job again, or tries a stuck one (a recurring job that ran out of attempts) on the next pass, which `jobs list --state stuck` lists; and `nextly jobs run` runs one pass of the queue now; both need manage-background-jobs. `jobs.list`, `jobs.get` and `jobs.cancel` answer at version 2. New `nextly webhooks list`, `webhooks get <id>` (with its latest deliveries), `webhooks test <id>` (one signed sample event) and `webhooks redeliver <webhook id> <delivery id>`. `test` and `redeliver` are declared as reaching outside the site, and their `--dry-run` sends nothing.
