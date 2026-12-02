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

A Divider with no width of its own now runs across its parent's full content width on the canvas and the published page, in any parent: a Stack, a Row or a Grid, centered or not. Before, a Divider in a centered section or a Grid was 0px wide and could not be seen. After upgrading, such Dividers on existing pages appear as full-width lines. A Divider with its own width is drawn as before. One known limit: a Divider that had its own left or right margin and no width now runs past its parent by that margin. Give it a width, or use the parent's padding, instead. In the builder, its Width under "Inside its parent" offers Fill (the default) and Fixed. Its line color shows the site's border color, tagged "Border · site". Any value a block's defaults read from a site variable is now tagged the same way ("Primary · site", not "Primary · block defaults").
