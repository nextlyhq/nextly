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
"@nextlyhq/mcp": patch
---

A block style or shared style editor shows only the settings that fit the blocks it styles. A Button style no longer offers an image's Fit and Focal point, and a style edited on its own draws no "Inside its parent" (a style has no parent to sit in): Grow, Align self and the other settings for a block inside a row or grid are added from "+ Add CSS property". A block style is judged by its block type, including the arrangement its base styles give it. A shared style is judged by the blocks on the page wearing it, and a setting shows when it fits any of them. While nothing wears it, every setting shows. A block on the canvas is judged as before.

Block authors can say that their block renders a picture, a video or an embedded frame with the new, experimental `replacedContent` hint on a block definition (`"picture" | "video" | "embed"`, typed as `BlockReplacedContent` in `@nextlyhq/plugin-sdk/blocks`). The core Image and Embed blocks set it. A style edited on its own offers a picture's settings only for a block type that says it renders one.
