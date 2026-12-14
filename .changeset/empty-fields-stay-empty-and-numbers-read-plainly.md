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

Empty fields in the builder's settings panel stay empty, and numbers read the way people say them. An empty size field no longer shows a made-up example such as "16px". Where a value reaches it from elsewhere, it shows that value with where it comes from, inside the field. A Button's inherited text size reads "Same as the text around it · 16 px". Measured sizes are rounded ("48", "6.5"), and a fluid value reads "32 → 48 px" in the spacing presets, the saved-values list and the bound chip, with the full sentence in its tooltip. Letter spacing starts in em, the Effects ranges read in full ("0 to 10,000"), and Background's own color row is "Color".

The padding popover keeps its title, number and "Apply to" in view while its presets scroll, and its chips wrap. A long list keeps its rows still as its scroll arrows appear, so a click picks the row under the pointer, and "Add CSS property" keeps its results in view. Nothing stored changes.
