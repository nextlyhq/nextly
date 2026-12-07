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
"@nextlyhq/mcp": patch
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

The page builder's bar draws the Languages button, beside undo and redo, on a translated page of a site with more than one language. It is the same button as in the entry and Single editors: the count of translations that need work, each language with its state and its word, the filter past eight languages, and "Publish other languages…" and "Manage languages…" where the person may. It is not drawn on a one-language site, on an untranslated page, or on a header & footer set's own bar. On a phone the word steps aside for the globe.

For plugins (`@experimental`): `@nextlyhq/plugin-sdk/admin` exports `DocumentLanguages`, the editor's own Languages button for a full-window document view's bar that replaces the header. Place it with no props, or with `iconOnly` where the bar is too narrow for its word. It renders nothing outside a translated document's editor.
