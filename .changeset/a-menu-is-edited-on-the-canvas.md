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

A Menu is edited on the canvas.

- A click on a menu link selects the Menu and opens that link's row in
  Content › Links. A double-click edits its label in place; Enter or Escape
  keeps the words, as one step to undo, and a label left as it was keeps
  following its page's title.
- While a link with sub-links is open in the panel, its dropdown shows open
  on the canvas.
- "Show ☰ menu on" offers the site's own screen sizes, smallest first
  ("Mobile", "Tablet and smaller", and any the site added), between "Never"
  and "All screen sizes". "Tablet and smaller" is chosen until another is.
- While the canvas shows a screen size that uses ☰, "Preview: Closed · Open"
  opens the phone menu on the canvas only. The live page starts closed.
- Layers shows a Menu as one row with its count of links ("Menu · 5 links").
- Removing a screen size counts the menus that show ☰ at it, asks before it
  saves, and says where their ☰ shows instead.
- Letters typed on Add link before its search has focus start the search.
- For block authors: `phoneMenuWidthOf`, `PHONE_MENU_NEVER` and
  `PHONE_MENU_ALWAYS` (where a Menu shows ☰), and `menuLabelProp` and
  `menuLinkOfLabelProp` (the name a link's label goes by on the canvas) are
  exported from `@nextlyhq/blocks-react`, experimental.
