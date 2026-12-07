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

A start whose retention windows differ from the ones the site last started with now records a security row, "Log retention changed", by the System, naming each window before and after (in days, or "forever") for the activity log, the security log and agents' read rows. Only owners read it. A site's first start on the default windows records nothing; a first start on a custom window records it once, without the earlier windows. The windows last started with are kept in `nextly_meta` under `audit.retention.windows`.

The agents' read rows window, 30 days, is now declared beside the other two (`DEFAULT_AGENT_READ_MAX_AGE_MS`) for when agents' reads are recorded, and the defaults stay 90 days for activity and 180 for security, set in configuration only. A row the security log can't store fails the check, and the record of the windows rolls back with it, so the next start writes the row.

The new "Keeping the log append-only" docs page gives the PostgreSQL grants (each log named with its schema) and the MySQL triggers (comparing each held column as bytes) that let the site's database user add, erase, rename and prune rows and refuse any other edit, the step for a log kept forever, an optional step that deletes only rows past their window, and says SQLite can't enforce it.

Plugin authors: `ctx.db.contributed("audit_log" | "activity_log", columns).set(...)` is now refused with an `INVALID_INPUT` error naming the log, whatever it sets. Log rows can't be edited after they're written. A plugin may still add a column to either log and read it with `get` and `getMany`; keep anything it records about a log row in its own table, keyed by the row's id. The schema comment that listed three of the columns erasure edits now points to the page, which lists all of them.
