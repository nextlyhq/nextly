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
---

A site that isn't production stays out of search, with or without the SEO plugin. On a local or staging site (a Vercel preview included) the site's Proxy sends `X-Robots-Tag: noindex` on every response it matches, read from the deploy without starting Nextly; `nextlyRobots` keeps the site's rules, so crawlers reach pages and read their `noindex`, and names no sitemap on staging, where `nextlySitemap` answers not found. Both helpers now answer when asked rather than at build, so one build serves the right files as staging and as production; the function `nextlyRobots` returns is now async. Off production, System health has a Search line, and warns "Pages can be indexed" with a link to add the Proxy where the site's home page doesn't send `noindex`.
