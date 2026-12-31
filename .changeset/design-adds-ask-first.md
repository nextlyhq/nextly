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

Every "+ Add" in the Design panel now asks before it makes anything. Adding a color, type size, spacing, radius, shadow, font, font weight or other value, a group of colors or a text style opens a form beside the panel, and nothing is added until you press its own Add button or Enter. Cancel, Escape and a click outside leave the list as it was, so no "New radius" is left behind. "Add another" adds and starts the form over for the next one. A value left without a name is named by what it holds, such as "Radius 12 px" or "Color #1D2B6B".

The Design panel's title, tabs and search stay in view while a tab scrolls, with the heading of the group being read held under them. The contrast badge of a new color names the pair it checked, in light and in dark, and its full table opens on hover, focus or a click and stays until closed. Styles can be filtered by All, Unused and Used on this page, with Locked beside them, and a block's default style reads "Default for Button". While usage is counted the panel says "Still checking" instead of a zero, "Clean up unused…" waits for the count, and "Count now" is gone. One shared style can still be removed meanwhile: the site counts the pages first, and keeps the style if a page uses it. "Add the starter spacing and radius" lists what it would add before adding it, and one Undo takes back everything an import brought.
