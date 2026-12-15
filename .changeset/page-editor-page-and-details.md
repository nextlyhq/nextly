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

The page editor has one top bar and two views of the page: **Page | Details**. **Page** is the canvas with its tools. **Details** shows the page's fields, drawn by the entry's own form: its tabs, the tabs plugins add, and its fields, with the page's **Code** tab last for someone who may change the site's settings. Everything else in the bar stays put in both views; in Details only the devices, the zoom, the panel buttons and the left bar step aside. Switching keeps unsaved changes, the selected block, the zoom and scroll, your place in the fields, Undo, the language and any errors, and never saves or asks. The view is in the address (`?view=details`), so Back, a reload and a shared link open the same one.

For a page, Details replaces the Page settings dialog: **All page settings…**, a Pages row's **Settings**, a page check's fix and a refused field's **Show me** open Details, and the dialog's General and More details tabs are gone. A component, a saved section and a collection template keep their Settings dialog. Where the SEO plugin is installed, a page shows one SEO tab in Details, the entry's own, and its page checks open it there.

For plugin authors, a document view can now show the document's own form body as a second view in place of its surface. New in `@nextlyhq/plugin-sdk/admin` (experimental): `useDocumentDetails()`, which answers `{ shown, show }` or `null`; `<DocumentDetailsBody tabs unsaved />`, which draws the form's body with the view's own place's tabs after the form's; and `useDocumentViewUnsaved()`, which lets a tab in that body read the view's own field as the view holds it, unsaved, without it being written to the form. New in `@nextlyhq/builder/shell` (experimental): the shell's `details` prop, which draws a second view in place of the canvas, and the `details`, `editorView` words in `EDITOR_WORDS`.
