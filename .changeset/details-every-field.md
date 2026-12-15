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

The page editor's **Details** now shows everything the entry's form does. Beside the fields is the form's own side panel, with its sections in the same order: the status, the schedule and review where the entry has them, its details, and every section a plugin adds to the edit page. The Page Builder field is among the fields as one line, "Page content and layout · 12 sections", with **Edit on page**, which goes back to the page; the page's header and footer choice stays under it. A Single that opens in the page editor has the same Details. Plugins need no change.

A page's **⋯** menu in the page editor no longer lists **Open in the content editor**, as Details now has all of the form. The form still opens from **Edit details** in the Pages list. A Single keeps the row while the page editor has no history for it.

For plugin authors, `<DocumentDetailsBody>` in `@nextlyhq/plugin-sdk/admin` (experimental) takes `drawsField`, which draws the view's own field among the others instead of leaving it out, for a field whose editor draws something other than a second editor there (`useDocumentViewUnsaved()` says which field the view holds). `EDITOR_WORDS` in `@nextlyhq/builder` gains `pageContent` and `editOnPage`.
