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

Plugins can add their own Inbox kinds (experimental). A plugin declares each kind with `defineNoticeKind` from `@nextlyhq/plugin-sdk` and lists it in `contributes.notices`: what it is for (`activity`, listed in For you, or `operational`, an alert listed in Alerts), the permission a person must hold to receive it, its default channels and its words. It records and fixes its own items through `ctx.notices`: a For-you item reaches only the people it names who hold the permission, an alert reaches everyone who holds it, and nobody is told of their own act. A plugin's items follow every Inbox rule core's do, and are emailed an hour later if still unread.

The site refuses to start, naming the plugin and the kind, for a kind with any intent other than those two (`promotional` included), a key outside the plugin's namespace or in core's, a key declared twice, an audience permission the site doesn't have, a kind that sets `critical`, an email timing other than "if unread after 1 hour", or more than 10 kinds from one plugin.

In Account settings › Notifications, a plugin's kinds are listed under the plugin's name. In the Inbox, a plugin's items name the plugin as their source.
