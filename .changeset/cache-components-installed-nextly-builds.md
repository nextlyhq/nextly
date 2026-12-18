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

A site with Cache Components on now builds and serves its content pages, page-builder pages among them, with `nextly` installed from npm. Before, `next build` failed on the first published page with "Next.js encountered the unstable value `new Date()` while prerendering", and a page first built on request answered 500. Nextly now takes the setting from the app's `src/nextly/cached-read.ts` (`registerCachedRead`), which the root layout loads during `next build` too, and from `instrumentation.ts`, rather than from `process.env.__NEXT_CACHE_COMPONENTS`, which Next.js sets only in code it bundles. A site that copied that value into `process.env` itself can drop the copy.
