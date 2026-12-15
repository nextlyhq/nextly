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

On the builder's canvas, the page now sits in a thin 4px margin instead of running edge to edge. A selected block that meets the page's edge, such as a Form placed straight on the page, has its selection outline drawn in that margin, outside the block, so the outline no longer covers the block's first letters (a Form label "Email" read ":mail" while selected). A full-width Section still shows all four sides of its outline. The published page does not change.

`@nextlyhq/builder/shell-state` now exports `CANVAS_WELL` (4), the margin's width, and `MIN_CANVAS_PANEL_WIDTH` is `MIN_CANVAS_WIDTH` plus the margin on both sides (488 rather than 480).
