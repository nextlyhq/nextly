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

Each person chooses, per kind of notice, whether it reaches them in the app and by email, in Account settings › Notifications, reached from the Inbox's "Settings" and the Inbox page's "Notification settings". Switches start at the kind's default, save at once and reset to defaults; a critical alert always reaches the person one way, and a workflow email goes only when the site's switch for it is on too. In the app off hides a kind from the person's Inbox and counts; Email off stops its email, including one already queued. Release alerts are declared to email at once, an exception to the hour an email is meant to wait for its item to stay unread. Until notice emails wait that hour, workflow emails are declared at once too, since that is when they go, and the API key expiry alert, which no email sends yet, says it can't be emailed. New, all experimental: `GET`, `PATCH` and `DELETE /api/notices/settings`, `nextly.notices.settings.get`, `.update` and `.reset`, a notice kind's `channels.email: "never"` and `siteEmail`, and the core table `nextly_notice_settings`, which `nextly migrate` creates.
