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

The page builder calls saved sections "Sections" everywhere they are named: the Page Builder menu, the list's title and its buttons, the overview, the Add panel's tab, "Add a section", "Browse all blocks and sections →", the connected-fields page's tabs, the import and export messages, and the update and permission messages. The action that makes one is still "Save as section…", and the collection's slug and its address do not change.

The word "area" no longer appears for a part of a block. A lock says "This part of Hero is locked to its content", and the lock hints say "The part it sits in fixes this". The Menu block's style for the link to the part of the site a visitor is in is now called "Current page link", and the shortcut sheet says "Move to the next part of the editor".

Upgrading changes the labels the page builder's Sections collection stores, which are settings: run `nextly migrate:create` and `nextly migrate` so the admin's list and form show the new names. Nothing else changes: the collection's slug, its fields, routes, API paths, style ids and class names stay as they were, and no data moves.
