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
---

Design's previews now look like what they preview. Spacing bars are as long as their value, a fluid one solid to its smallest and faded to its largest, with a mark at the end of a value too long for the row. A radius is drawn as a corner wearing it, a shadow on a small card, and the content width as a bar inside the screen's width.

Text previews draw in the site's real fonts: Site text rows, type sizes, text style rows and the Fonts list. The site's own faces are loaded into the builder under preview-only names, from the site's media only, so a site font called like the builder's own never restyles the builder. Previews keep the order of their sizes, with a fluid size measured at the canvas's width. A row pointing at a type size names it with its values ("H1 · 32 → 48 / 1.17"). A row that sets nothing shows what the page measures ("16 / 1.5 · site's own").
