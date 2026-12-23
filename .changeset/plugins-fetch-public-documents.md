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

A plugin can fetch a public document, such as the JSON file a service publishes about itself, from an address it is handed, through `ctx.publicDocuments` (`@experimental`). It declares `capabilities.publicDocuments`, and the site lists it in `security.publicDocumentPlugins` in `nextly.config.ts`, or the site refuses to start, naming the line to add; `nextly plugins add` shows the access before installing. Every such request is one `GET` over `https` to port 443, with `Accept` as its only header and no redirect followed, sent only to an address judged public by the same rules as `ctx.fetch`, within 64 KiB and 10 seconds that a plugin may lower and never raise. Plugins can also read `ctx.site.ownHosts`, the hostnames the site is served from, including the CDN, bucket or Vercel Blob store host its storage serves media from; a storage adapter whose stored paths are already full URLs names that host through a new optional `publicHost()`, which the Vercel Blob adapter implements. Nothing changes for a site or plugin that doesn't use them.
