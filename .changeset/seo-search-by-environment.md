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
"@nextlyhq/plugin-ai": patch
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

With the SEO plugin, a site that isn't production now stays out of search on every host, a production address included, and sends no search pings: a local or staging site (a Vercel preview deployment included) gets `X-Robots-Tag: noindex` from the plugin's guard too, and its IndexNow notices are dropped; on staging the plugin's `/sitemap.xml` answers 404 and its robots.txt names no sitemap. A held production site keeps its IndexNow notices waiting, unsent, and the SEO Overview says why no pings are sent. A production site behaves as before.

Plugins read the site's production addresses from core: `ctx.site.productionAddresses` lists the origins `NEXTLY_PRODUCTION_ADDRESSES` names, read with no database (`@experimental`). The SEO plugin reads them there and no longer reads the variable itself; the addresses saved in its settings still apply where the variable is unset. `buildSitemapUrls` and `generateSitemap` now read only the `productionAddresses` they are passed: a site that calls them in its own route and relied on the variable passes the list itself.
