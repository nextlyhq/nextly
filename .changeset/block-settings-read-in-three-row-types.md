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

In the page builder's block panel, every setting now reads in one of three rows: its label beside the field for short settings, above it for values that need the width (long text, links, images, lists), or side by side for values that belong together (Min width and Max width, a position's Top, Right, Bottom and Left). Labels share one column in Content and Advanced and take a second line instead of being cut, and no row moves its label above its field when the panel is dragged narrow or a scrollbar shows. A Form's picker, "Send to" and "Button text" read in one look, an Embed's settings are evenly spaced, and a Menu's phone settings read "Collapse at", "Show 'Menu' label" and "Opens". Dropdowns and rows of choices show their help line (a Heading's Level: "Use Heading 1 once per page."; a Menu's Direction: "Down suits a footer or a side menu."). Fields that can be connected to data end at the same edge as those that can't, the panel's ⋯ menu items start at one edge, and a background image is one control with Choose or Replace, Upload, Remove and a "Paste a link" field, none sitting on another. What each setting stores and does is unchanged.
