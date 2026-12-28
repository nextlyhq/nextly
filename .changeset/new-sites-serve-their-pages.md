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

A new site with the page builder serves its pages, and one with the SEO plugin its sitemap, robots.txt, llms.txt and redirects. `nextly plugins add @nextlyhq/plugin-page-builder` (which `create-nextly-app` runs for the Website start) adds the route that serves every published page and the homepage, `src/app/(frontend)/[[...slug]]/page.tsx`, installs `@nextlyhq/blocks-react` beside the plugin, and names a route of yours that also serves `/`. `nextly plugins add @nextlyhq/plugin-seo` adds `src/proxy.ts` and wraps `next.config` in `withNextly()`. Neither ever writes over a file of yours. `withNextly()` now takes a config typed `NextConfig` (it refused one, failing `next build`'s type check), keeps `bcryptjs`, `sharp` and `esbuild` out of the server bundle, sends the upload header rules once, after the config's own, to a config that sends them already, and refuses a config written as a function, whose settings it would otherwise drop. While a file a plugin declares as conflicting is in the project, `nextly plugins add` copies none of that plugin's files and says what to do, since the two would stop the build.
