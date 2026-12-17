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
"@nextlyhq/plugin-ai": patch
---

The page builder describes each screen size one way everywhere: "Desktop · 1025px and wider" and "Tablet · up to 1024px", in the device buttons, the device menu, Settings › Screen sizes and while editing screen sizes. The container width editor says "container width" in its placeholder, its errors and its "Add container width" button, shows no error on a row nothing has been typed into (an empty new row is simply not saved), and states one limit for both lists. Design › Text's range for growing text is called "Fluid text range", so "screen sizes" means one thing.

The page settings panel's "Content this page loads" line shows only once the page is within 20% of its limit (or when it could not be counted), as the top bar's meter does; Page checks still gives the count at every level. The homepage's address line is one sentence. The single-letter shortcuts switch moves from Help to Settings, under "Only for you". Hosts drawing the builder's Settings receive it as `editorPreferences` on the dialog state.

The builder's remembered choices in the browser (folded groups in Design and Pages, font previews, the two-headers notice, insert counts and the repeated-text hint) are now kept under the admin's `nextly:page-builder:` prefix, so signing out clears them; a choice kept under the old `nx-pb-` key is moved the first time the editor opens, so nobody loses one.
