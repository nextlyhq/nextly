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
"@nextlyhq/mcp": patch
---

Each site now makes a random site ID on its first start and keeps it in its own database, never worked out from its address, owner, content, database or machine; a copy of the whole database keeps it, and two instances starting together end with one. The install ID the installer wrote into the project is kept too, once. The site keeps a "Share anonymous usage data" switch, read with `GET /api/usage-data` by people who may read settings and changed with `PATCH /api/usage-data` by people who may change them, as a signed-in person from the site's own pages; API keys are refused. While `NEXTLY_TELEMETRY_DISABLED` or `DO_NOT_TRACK` is set on the server the switch is locked and the read names the variable. Each change is in the activity log, written with the change itself. Both routes are experimental. Nothing is sent yet.
