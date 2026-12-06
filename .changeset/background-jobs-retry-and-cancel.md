---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
---

A person who may manage background jobs can now retry a failed job and cancel one that hasn't finished, through `POST /api/jobs/{id}/retry` and `POST /api/jobs/{id}/cancel` and through `nextly.jobs.retry()` and `nextly.jobs.cancel()` (experimental). Retry queues the same job again with fresh attempts; Cancel ends a waiting, retrying or failed job as the new Cancelled status, lets a running job's attempt finish without trying it again, and is refused for the site's recurring sweeps. The jobs list says who retried or cancelled each job and when, and which jobs are sweeps.

A retried job takes back the dedupe key it was queued with, and Retry is refused when a newer job of the same work already holds it. Deleting a person erases them from the jobs they retried or cancelled.

Existing sites get three new nullable columns on the jobs table, `cancel_requested_at`, `person_actions` and `released_dedupe_key`, on every database. Run `nextly migrate` after upgrading, as for any release that adds core columns; until then the background jobs runner can't read the jobs table. No stored row changes.
