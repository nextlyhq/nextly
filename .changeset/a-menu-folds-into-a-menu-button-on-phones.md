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

A Menu folds into a ☰ button on phones, and its parts can be styled.

- Below a screen size (the first one below Desktop by default; "Never" and
  "All screen sizes" too), a Menu's links fold into a ☰ button, with the word
  Menu beside it unless "Show the word Menu" is off. Pressing it opens the
  same links as a panel over the page, below the header or full screen
  ("Phone menu opens"), with each dropdown's sub-links folded under a
  toggle. "Close" takes focus as it opens; Escape or Close shuts it and puts
  focus back on ☰; the page behind holds still. No script: a browser
  without popover keeps the plain list, a column on phones. A screen size
  that is removed from the site falls back to the default.
- "Direction" lays the links across or down.
- Style offers the Menu's parts: Menu (Gap, which offers the site's spacing,
  and Align, with Spread out), Links (color and background at rest, on
  hover, on focus and pressed, and the focus ring), Current link, Current
  area, Dropdown, ☰ button and Phone menu. A link's states are rows of their
  own rather than the Style tab's states, which apply to the whole menu.
  Defaults come from the site's variables, so a new menu matches the site in
  light and dark.
- Every menu control draws a focus ring, and the panel's links are 44px
  tall.
- For block authors: a new experimental style group and support key,
  `menu`, whose values are custom properties on the block's root.
