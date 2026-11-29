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

A new Menu block draws a site's navigation on the published page, with no script: a landmark named "Main menu" in the site header and "Menu" elsewhere (or the author's own name, from Advanced › Screen reader label), holding a list of links. Each link is a picked page, or another entry with its own address, or a typed link, and may hold one level of sub-links. A picked page with no label of its own shows the page's current title, so a rename or a new address reaches the menu with no edit. The link to the page being read is marked for screen readers (`aria-current="page"`) and with the "Current link" look; a link the page sits under gets the "Current area" look; and a deleted, unpublished or withheld page's link is left out. A menu's pages are read as a visitor reads them, in one batch per collection, and named by the field each collection names its entries with. The editor offers the block, and the blocks entry publishes it, once its links can be picked there. The render context gains an optional, experimental `resolveEntryLinks`, which the published routes answer. The page data meter now counts a page builder page's links as its route reads them from the address store, one read per link and one per batch of a menu's entries, where it used to count the pages route's three reads apiece; `countPageReads` gains an optional, experimental `links` option saying how the route finds a link's address.
