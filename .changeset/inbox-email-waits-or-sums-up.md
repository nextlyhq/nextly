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

Inbox emails now go when each kind of notice says: at once, if still unread after an hour, at most hourly, or in a daily summary. Workflow emails (assigned to you, approved, changes requested) now wait an hour and go only if the person hasn't read the item, marked it Done or seen it otherwise dealt with by then; before, they went at once. Release alerts (a release stopped, or missed its time) still email at once. Failed background jobs and failed webhook deliveries, which were not emailed before, are now emailed as one summary an hour per person, listing the items still unread, at most 20, with a link to the Inbox. The plugin event abandoned alert still sends no email by default, and someone who turns its email on gets the same hourly summary. A daily summary covers the day in the site's time zone from General settings, or the UTC day when none is set. Only a critical alert, or one whose email always goes, may email at once: defining any other kind of notice with `emailTiming: "immediate"` is refused. On a site with no email sending set up, nothing is sent and nothing fails, and the Email switches in Account settings › Notifications say "Email isn't set up on this site". There, a critical alert always reaches the Inbox: its In the app switch is shown on and locked, and turning it off is refused.
