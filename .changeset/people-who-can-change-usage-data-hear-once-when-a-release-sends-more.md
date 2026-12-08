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

People who may change a site's "Share anonymous usage data" switch can now be told once, per person, when a release sends more: `GET /api/usage-data/notice` says which notice version is owed to the person asking, and `POST /api/usage-data/notice/dismiss` keeps that they dismissed it, so it comes back only when a later release adds more. Only signed-in people who may change general settings can use either route (API keys and agent passes are refused), dismissing must come from the site's own pages, nothing is owed while the switch is off or locked, and a site first set up on a release is not told that release's notice as news. Both routes are experimental. No notice is owed yet, because sites send nothing yet; it appears from the release that starts sending. Nothing is sent.
