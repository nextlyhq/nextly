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

An AI task can run over many entries in one background job: a task that declares `bulk: true` and keeps its result as a suggestion, over up to 1,000 entries. `@nextlyhq/plugin-ai` has routes to estimate a job (how many entries, how many have a saved answer, the cost and what is left of each budget), start the one estimated, follow it, and cancel or resume it. Each result waits beside its entry for a person, and nothing is published. A job pauses when a budget runs out, the provider fails 5 times in a row, or an entry comes to cost more than was agreed to, or has a price where none was known. It keeps what is done, and goes on only when somebody resumes it: entries put back by the pause are run again last, and one that fails the same way again counts as failed. Every entry is run as the person or API key that started the job, judged again before each one. Plugins can run an AI task as a route's caller or a run's starter with the SDK's experimental `runAITaskAs`. A run whose answer is saved is now answered though a budget is used up, since it costs nothing.
