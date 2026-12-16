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

Page Builder options are written once, in `pageBuilder({ … })`. A page route made with `createBlocksPage`, `createPublicBlocksPage`, `createSinglePage` or `createContentPage` now reads `remotePatterns` and `limits` from the page builder when it states none of its own, so published pages load media only from the hosts the editor allows and are drawn within the same limits. `loadSiteStyle()` given no `defaults` reads `pageBuilder({ siteStyle })`, so a route no longer repeats its screen sizes and every setting the code locks holds on published pages. Routes that still pass these values keep working and use their own; where a route's `limits` or `hostPolicy.remotePatterns` differ from the page builder's, the server logs a warning once. A site that set `remotePatterns` without passing `hostPolicy` to its route now has that list enforced on its published pages, as the editor already did. The docs have a new reference page listing every `pageBuilder()` option with its default and which settings the admin shares.
