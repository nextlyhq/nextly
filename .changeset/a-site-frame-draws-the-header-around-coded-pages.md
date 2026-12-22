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
"@nextlyhq/plugin-ai": patch
"@nextlyhq/plugin-accounts": patch
---

A page written in code, such as an account, search or product page, can wear the site's own header and footer. `createSiteFrame(pages)` from `@nextlyhq/blocks-react/next`, built from the same options as the page route, gives a `<SiteFrame>` that draws the site's header and footer, its variables, fonts and CSS around the page's own content: the default header and footer, none, or a published component named by its slug. They are chosen, read, cached and refreshed exactly as a builder page's are. A `path` marks the menu's link to the page as the current one. While Nextly can't be reached, a kept page keeps its last good version, and `whenUnavailable: "draw-content"` draws a per-visit page's content without them. The frame adds no code from Settings > Code. Experimental.

The page route takes a new `main` option: the page drawn inside one `<main id="main-content">` with a skip link to it first, and no second one where the page's blocks draw their own. Off by default, since a site's own layout may draw its `<main>`; turn it on where it doesn't, never both. `skipLinkLabel` sets the skip link's words, one string or one per language. Experimental.
