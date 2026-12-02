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

Page builder: a Column can be a link, as a Box and a Card can.

- Column gets the same Content › Link setting as Box and Card, stored under the same names (`link`, `entryCollection`, `entryId`, `target`, `rel`). Section still has none. A linked Column is stored and edited; its published markup is unchanged for now, as it draws its own tag.
- Box, Card and Column gain one optional setting, "Screen reader label" (`linkLabel`, `@experimental`). Left empty, its field shows the name the link is read aloud by without one: the first heading inside, else the address. Stored linked Boxes and Cards keep every value; nothing is migrated.
- Under each container's Link, one line says "Visitors can click anywhere on the box." (or card, or column). It replaces the Card's earlier "The whole card becomes the link".
- A Text's Content tab says how to link words: "To link words, select them on the page and press Link (⌘K)", with Ctrl+K on Windows and Linux.
- The text format bar never covers the block bar or the selected words. Where both sides of the words are taken, it steps past the block bar. A block bar drawn inside a block, over its first line, steps aside while words in it are selected, as it does while typing, and comes back when the pointer moves.
