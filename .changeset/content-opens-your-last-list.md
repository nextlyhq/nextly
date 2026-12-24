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

Content is one panel. A click on Content opens the list or Single you last opened from its panel, the same on any device, or the panel's first collection or Single when there is none or you may no longer read it.

- The Content page with its two tables is gone. `/admin/content`, `/admin/collections` and `/admin/singles` now lead where a click on Content opens, in place of themselves, so Back skips them.
- The panel's box reads "Search or jump to…" and opens the command palette holding what you type: on a click, Enter, Space or typing, never on focus alone. It no longer filters the panel. Its shortcut reads ⌘K on a Mac and Ctrl K elsewhere.
- Every way from a Single back to Content (its back link, the top bar's trail and the panel's title) opens the next place to read, never that same Single. The trail of a Single is now Content, then the Single. For plugin authors: `useDocumentOpensIn().list.address` for a Single is now `/admin/content?leaving=<slug>`, a query string included, in place of `/admin/content`. Link to it as it is; to tell whether a page is Content, compare its path, not this address.
- Someone who may open no collection and no Single, or a site with none, sees one page saying so, offering to build one where they may, with no empty column beside the rail.
