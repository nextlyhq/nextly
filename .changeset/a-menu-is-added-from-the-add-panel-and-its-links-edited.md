---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/mcp": patch
---

The page builder offers a Menu block. Search the Add panel for "menu", "nav", "navigation", "links" or "header" to find it. A new Menu asks on the canvas "Which pages should this menu link to?", with the site's pages to tick (published first, in the Pages panel's order), "Add links" and "Start empty"; the ticked pages become its links in the same undo step as the add. An empty Menu says "No links yet · Add link" on the canvas and draws nothing on the published page.

Content › Links lists a menu's links as rows you drag, or move with the arrow keys on their handle. Each row's ⋯ holds Edit, Add sub-link, Move into dropdown above, Duplicate and Remove (a sub-link offers Move out of dropdown). "Add link" opens the site's link picker, which now says "Search pages or paste a link" in every link control, and a picked page is linked by reference, so its title and address follow the page. A page link's label shows the page's title until you type one; clearing it goes back to the title. "Add its sub-pages" adds the pages under a page's address as sub-links, once. A row says "Page not found · Pick another page" or "Not published · hidden on the site" for a page that is gone or a draft, and Page checks lists those links, links with no label, and two menus with the same screen-reader name; an item opens the link's row. Every change is one undo step, written as an ordinary update of the block's links.

For hosts and plugins (all `@experimental`): `menu` and `menuLinksOf` are exported from `@nextlyhq/blocks-react/blocks`, and `menu` joins `coreBlocks`; the Menu also offers a shadow. The pages search takes `refs`, the pages to read by reference, up to one answer's worth. The builder's content services gain `findSitePages`, `AskedSetting` gains an optional `item` that opens one item of a setting's list, `PageFacts` gains `linkedPages`, the link control gains an exported `LinkPicker`, and `@nextlyhq/builder/shell` exports `readPickedPages`.
