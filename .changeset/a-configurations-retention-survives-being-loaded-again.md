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

A configuration's retention now survives being loaded again. The config loader behind every CLI command and the development start took the `defineConfig(...)` export through `defineConfig` a second time, and the second pass resolved the retention from the `audit` and `webhooks` blocks, which the sanitized export no longer carries. So `audit: { retention: false }` and any custom audit window fell back to 90 and 180 days in development, and `webhooks: { retention: false }`, a custom webhook window and `webhooks.audit: true` fell back to the defaults there and in `nextly webhooks:prune`.

`defineConfig` and `sanitizeConfig` now return a config they already made as it is, a copy of one keeps the retention it resolved, and the loader no longer sanitizes an export that `defineConfig` made.
