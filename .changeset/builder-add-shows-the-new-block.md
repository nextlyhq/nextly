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

Dragging a block from Add or Components now shows its icon and name beside the pointer, next to the drop line. The preview hides over a place the block can't go, and goes away when you drop it.

A block added from Add or Components, by a click or a drop, now scrolls into view and is outlined for a moment. If you've asked your system for less motion, it doesn't scroll smoothly and the outline doesn't fade. The right panel opens the new block on its Content tab, or on its first tab if it has no Content tab.

Duplicating a block you named now numbers the copies: "help copy", then "help copy 2", "help copy 3", and never "help copy copy". The copy gets the first name no other block on the page has.
