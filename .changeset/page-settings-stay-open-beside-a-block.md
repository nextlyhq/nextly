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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-ai": patch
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

The Page Builder's right panel has "Page settings | Block" at the top. With nothing selected it shows the page's settings; with a block selected it shows the block, and choosing Page settings shows the page's without losing the selection. Page settings now holds the title, the page URL, the header and footer, one line on the page's search result with the SEO plugin's "Open SEO", one line on its publishing, and a line naming the fields that are in Details, which replaces "All page settings…". A collection field with the new experimental `admin: { pageSettings: true }` is shown there too, editing the same value as in Details; a repeater, a component, an upload, a JSON field, or a group holding one, stays in Details. On a page that shows two headers or two footers, "Change in Page settings" goes to the page's own row there: Header for two headers, and now Footer for two footers.

For plugin authors, `useEntryFieldsPanel` takes two new experimental options: `only`, the fields to draw by name, and `idScope`, which keeps their element ids apart from another drawing of them on the same screen. Each field in `useEntryFieldsLayout().contentFields` says with `pageSettings` whether it is drawn there, and with `shownBy` which field decides whether it shows; the new `arrangedFields` lists those inside an unnamed group.
