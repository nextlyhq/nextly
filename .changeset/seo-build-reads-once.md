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
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/builder": patch
"@nextlyhq/module-specifiers": patch
---

`next build` makes far fewer database round trips for pages built in code that use `seoMetadata` and `seoStructuredData`, which shortens builds that run far from their database. While the site is built, each build process reads the SEO settings once rather than several times for every page, reads each page's SEO record once and reuses it for the page's head and structured data until it writes it, and records each page as one the build has in a single statement. Measured on five pages after the first: 285 statements down to 170 on Postgres (settings reads 50 to 0, reads of the pages' records 35 to 10, build records 15 to 5), and a rebuild with nothing changed rewrites no page's record. While the site is served nothing changes: every read is made afresh, so a save shows at once.
