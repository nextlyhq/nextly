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
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/mcp": patch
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

Admin screens send fewer database statements for the Inbox. Every screen reads the Inbox counts, and each read used to re-check the alerts found only by reading (scheduled work not running, a webhook failing): six statements on every screen of a healthy site. Each of those checks now runs at most once every 30 seconds per site, and the reads in between show the alerts as the last check left them, so a healthy screen sends three statements for the Inbox instead of nine. A problem the checks find, which takes minutes to arise, can show in the Inbox up to 30 seconds later than before.

While the "Scheduled work isn't running" alert is open, one read of the Inbox now asks whether scheduled work is running once rather than twice. Recording an alert for everyone who may see it (such as "Email isn't sending") works out the roles holding its permission once rather than twice.

For plugin authors: an alert kind's `resolve` is now handed its own view of the work one read of the Inbox shares (`read`). The argument is optional, and a kind that ignores it works as before. No other kind sees a kind's view.
