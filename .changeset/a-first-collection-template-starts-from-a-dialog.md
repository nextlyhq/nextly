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
---

A collection's first template now starts from a short dialog. Pressing "Design how each post looks", on a post's Design card or in the builder's Pages panel (including "+ New collection template"), no longer creates an empty template at once. The dialog shows the address each post gets its page under: read-only where the collection's address is set in code, editable for someone who may manage template routing (shown in its one spelling, and checked by the server as you type), and otherwise "Ask an admin to set the address". It offers "Start from" Article or Blank, with Article chosen where the collection has a title field, and "Create and open builder". The template is made as a draft and opens in the builder previewing the post you came from (the most recent post from the Pages panel), with Back returning there. A post whose collection has a draft template now reads "Design: <template>" with a Draft mark and "Posts follow it once it's published."

The `create-template` template action (`@experimental`) changes:

- It always makes a draft. `publish` is no longer accepted, and a request that sends it is refused as invalid. To publish, send `publish-template` with the new template's id.
- It takes `start` (`"article"` or `"blank"`; by default Article where the collection has a title field, else Blank). The answer, a dry run's included, says which start was used in `start`. Both starts make an empty template for now.
- It takes `address`, stored as the collection's template address. Whenever an address is sent, the routing permission (`manage-template-routing`) is asked before anything else, and the address is judged by the same rules as `set-template-address`.

The template collection choices route also answers each collection's `singular` name.
