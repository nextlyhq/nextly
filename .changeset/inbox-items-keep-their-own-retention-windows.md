---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/mcp": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

Inbox items now keep the Inbox's own clean-up windows instead of the activity log's. An item is deleted 90 days after it was last recorded: its first report, its latest replacement, or, for an alert, when it was fixed, whichever is latest. A Done item is deleted a year after it was marked Done. An open alert is never deleted while it is open. Clean-up still runs in bounded batches, oldest first, without holding up the write that started it.

`audit.retention` no longer changes how long Inbox items stay; it governs the activity log alone. A site with `audit.retention: false` used to keep its Inbox items forever, and a site whose activity-log window is longer than 90 days kept them that long; on the first clean-up after upgrading, both delete the items past these fixed windows. An item brought back from Done counts as recorded at that moment, so its 90 days start again: it shows the time it was brought back and moves to the top of its tab. A person's items are still deleted with their account.
