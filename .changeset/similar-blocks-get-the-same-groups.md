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

Blocks that are alike now offer the same Style groups. Heading, Text, Rich text, List, Quote, Table of contents, Embed, Icon and Form gain a Shadow under Effects, as containers, Image and Button have. The Divider and the Accordion's questions gain Position, so every block but the Spacer has it. A question gains Shadow and Arrange: set to Row, its blocks sit side by side under its title on the canvas and on the published page. The Table of contents chooses the icon of its folding title as the Accordion does (+ / −, Chevron or None), and keeps the browser's own marker until one is chosen. Collection list and Entry content offer "Keep out of search previews", as every other container does. A stored block that sets nothing in a new group renders as before.

A question's blocks are now drawn inside a body element, `<div class="nx-bp-core--accordion-item--body">`, after its `<summary>`, which stays the first child of the `<details>`. They look the same: an empty question draws no body. A site stylesheet that reached a question's blocks as `details > …` should target `.nx-bp-core--accordion-item--body > …` instead.

For block authors (`@experimental`): a block part that takes the root's `display` through `takesFromRoot` is now where the block's children are laid out. The child gap spaces the part's children, and the flow margin gives way to `gap` there when the part is made flex or grid. A `display: none` routed that way still hides the whole block.
