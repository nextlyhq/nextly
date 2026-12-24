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
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

REST writes made with a session are now checked for where they come from. A write the admin's session cookie authenticates, through the REST API or the media routes, must come from the site's own origin or one listed in `NEXTLY_ALLOWED_ORIGINS`, as browsers name it in `Origin` (or `Referer`, or `Sec-Fetch-Site: same-origin`); otherwise it is refused with 403 `CSRF_FAILED` before anything runs. API keys are unaffected. Routes that read JSON now refuse another body type with 415 `UNSUPPORTED_MEDIA_TYPE`: send `Content-Type: application/json`. If the admin and the site are served from different origins, list the site's origin in `NEXTLY_ALLOWED_ORIGINS`.
