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

Someone whose role may read a page but not update it now opens it in the page editor, as everyone else does, rather than in the form. The editor is marked "View only" in its top bar, with the reason on hover, and both Page and Details work. It has no left bar, inspector, undo, search, checks or canvas controls that edit, and it takes no lock. Save and Publish follow the role, as on the form, and the server refuses a reader's change as before.

An access change, so the page can be drawn: the page editor's read of the site style (`GET` on the Page Builder's `/site/style` route) now also answers someone who may read, but not change, a page or another document the Page Builder opens. They get the sections the canvas draws with, without the list of design changes waiting to be published. The canvas's read of the site's CSS (`GET` on `/site/css/drawn`) answers them by the same rule, the editor's component library (`GET` on `/components/library`) gives them the published component definitions only (no drafts, no component never published, no usage counts), and the Layout choices (`GET` on `/layouts/choices`) give them the published Layouts with their header and footer regions only, so the page looks as it does on the site. All four reads ask one shared rule. Writes to components and Layouts, and their list screens, are unchanged. Writes to the site style and the site's CSS, the CSS settings read, publishing design changes and the design changes route are unchanged.

For plugin authors, two experimental additions: a document view may declare `opensForReaders: true` so readers open it rather than the form, and `DocumentViewProps.readOnlyBecause` (`"access"` or `"removed-from-code"`) tells a view that it stays read-only for as long as it is open. The editor shell takes an experimental `readOnly` prop that leaves out its side panels.
