---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/mcp": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

The Content panel lists the site's own content groups, each with its collections and Singles together.

- A group set with `admin.group` (or the deprecated `sidebarGroup`) is a folding heading holding the collections and Singles that name it, each in `admin.order` order, then the order the site declares them. A group sits where its first item falls.
- Types that name no group sit under "Collections" and then "Singles", after the groups. A site with no groups sees only those two headings, as before.
- A plugin placed in Collections or Singles gets one group under its name, folded until opened, with its item count, after everything else. A plugin with its own rail item, such as Forms, keeps its collections there only.
- A Single is marked "Single" beside its name, and still opens its editor directly.
- A group holding nothing the reader may read is left out.
- The content menu read (`GET /api/admin-meta/content-menu`) answers these headings as `groups`, beside `collections` and `singles`.
- A new collection or Single made in the Schema Builder's New dialog is saved with no icon unless one was picked, or came with the chosen template, so it shows the list or framed-page icon like a type made in code.
