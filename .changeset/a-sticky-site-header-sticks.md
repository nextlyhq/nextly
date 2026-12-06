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
"@nextlyhq/storage-uploadthing": patch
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
"@nextlyhq/mcp": patch
---

A Sticky block at the top of the site header now holds at the top of the window on published pages; before, it scrolled away with the page. A header whose top-level blocks include a Sticky one draws its `<header data-nextly-region="header">` landmark and the page root inside it with `display: contents`, so the block sticks against the page. Every other header is drawn exactly as before.

For a header that holds a Sticky block, a host's own CSS on `header[data-nextly-region]` (a padding, a border, a background) no longer draws, since the landmark has no box: put those styles on the header's own blocks instead. The landmark is still the page's banner.

A Menu's phone panel set to "Below the header" now takes the block that holds the menu as its own anchor even when that block is the header's top block, so Firefox opens it right under a Sticky bar after scrolling rather than near the bottom of the screen.
