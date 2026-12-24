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

A background job that fails waits longer before it is tried again, and recurring work that keeps failing is reported once instead of every few minutes. Run `nextly migrate` after upgrading: it adds four nullable columns to the jobs table.

- Retries start at 30 seconds instead of 1 second (still doubling, capped at 1 hour, 5 attempts), so a job gives up after 3.75 to 7.5 minutes rather than seconds. `defineJob({ retry })` now also takes `baseMs`, `capMs`, `whenExhausted` (`"fail"` or `"keepTrying"`) and `keepTryingEveryMs`, and refuses more than 25 attempts.
- A recurring sweep, or the job a plugin schedule runs, that runs out of attempts becomes **Stuck** instead of failing for good: it keeps its row, so the next pass no longer queues a fresh copy, is tried again about once an hour until it works, and is reported once, then again only if its error changes (at most once a day) or a person's Retry now fails. A success clears it and closes its alert. A kick (`runSweepNow`) leaves a Stuck sweep alone.
- A job whose type no running instance knows is tried every 10 minutes instead of every second, and reported once.
- Settings › Background Jobs gains a Stuck filter and badge, Retry now on a Stuck job (a Stuck sweep included), and Discard in place of Cancel on a failed job.
