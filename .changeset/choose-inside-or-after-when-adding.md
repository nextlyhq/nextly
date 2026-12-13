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
"@nextlyhq/mcp": patch
---

Authors choose where a new block goes before adding it. With a block that holds blocks selected, the Add panel's place line is now a small switch, "Inside <name> · After it", pressed where the pointed block would go (a Heading inside a selected Box, a Box after it). Pressing the other half adds the next block there, from either tab, and the switch then goes back to its default; selecting another block resets it too. A half that can't take the block is shown disabled, with the reason on hover and focus. Alt-click (Option-click on a Mac), or Alt+Enter on a tile, adds to the other place. The canvas insertion line follows the switch and the Alt key, and screen readers hear the switch's place and where each block was added. An empty container now takes a new block inside it, whatever the block, where it can hold it: selecting an empty Box and clicking Box nests the new Box, and pasting into an empty Box follows the same rule. A Section or saved section still goes after the band unless the switch is set to Inside.
