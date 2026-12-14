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
"@nextlyhq/storage-uploadthing": patch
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

Settings › Environments shows how the site you are on behaves: its environment and where it came from, its stamp, whether it is held and what waits, the safety defaults in effect, the test inbox (set by people who may change settings, recorded in the activity log), each webhook's "Send from this staging site", and the held newsletters and scheduled sends. A site's config may send a local or staging site's email or webhooks normally with `admin.environment.defaults` (`label` is now optional), shown as "changed in config" there and in System health. Plugins declare bulk and scheduled sends with `ctx.site.bulkSends` (held outside production and while held, released under the site's email rule) and their own held side effects with `ctx.site.declareHeld`; both are `@experimental`.
