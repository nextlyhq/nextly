---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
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
"@nextlyhq/plugin-ai": patch
---

Page Builder settings set in code are starting values. Where someone changes the screen sizes, the CSS variable prefix or the fluid text range in Settings or the Design panel, the screen shows "Changed here", the code's value ("Your code says …") and "Use the code value", which removes the change; saving the code's own value stores nothing, so a later change in code reaches the site. A setting can be locked in `pageBuilder({ siteStyle })` by writing it `{ value, locked: true }`: the site always uses the code's value, the admin shows it read-only with "Set by your developer", and every write of it is refused, from Settings, the Design panel, the API and server code alike. A site whose code draws its header and footer (`siteHeaderFooter: "code"`) now refuses a save of the site header and footer through the API too.
