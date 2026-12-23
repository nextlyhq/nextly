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

`@nextlyhq/plugin-ai` adds Settings › AI › Instructions to the admin, after Usage, for people who manage AI settings. It shows and edits the brand voice, with a counter of its 2,000 characters and its history, where an older version can be viewed and restored; the protected terms; the instructions for collections, Singles and their fields, added, edited and removed in one form with the same counter and each one's history; and the never-send list, beside the passwords, email addresses and form submissions that are always left out. One Save changes sends only the parts that changed, each to the route that owns it, and says a refusal beside its part. A new read-only route, `GET /admin-view/content`, asking for "Manage AI settings", lists the site's collections and Singles and their top-level fields' names for the page's pickers.
