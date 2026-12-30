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

A new project's first `next dev` on an empty database says once, at info level, that it is setting the database up, and no longer prints warnings that mean nothing there: no "run nextly plugins install" in development, where the start applies the plugins' schema itself; no plugin "expects schema version" before the start has applied any; no "applied without a drift check" for translation tables the start made moments before; no "not a recognized system resource" for a permission a plugin declares; and no failed read of the stored schema version. Each still appears where it is true: production still refuses plugins not installed, a development start with its schema apply turned off still names the install, a plugin truly behind on an existing database is still reported, a skipped drift check on an existing migration history is still said, and an unknown resource asked for through the API is still warned of.
