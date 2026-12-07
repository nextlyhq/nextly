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

The Menu block's sub-links now open in a dropdown, with no script. A top link holding sub-links goes to its page, and a small arrow button beside it ("More in <label>" to a screen reader) opens them; a top with no link of its own is itself the button. A dropdown opens on a click, a tap, or Enter or Space, never on a resting pointer; opening one closes any other; a click or tap outside, or Escape, closes it, and Escape puts focus back on its button; the next Tab moves into its links. Each dropdown is the browser's own popover, so it draws over a sticky, floating or clipping header, and it sits under its link where the browser has CSS anchor positioning, or as a panel near the top of the window where it doesn't (Safari 18). A browser with no popover (Firefox ESR 115) shows the plain list, each top's sub-links folded under a toggle of their own. The Menu's "Label" part is replaced by "Dropdown toggle" (`toggle`), and it gains a "Fold" part; the Menu isn't offered in the editor yet, so no stored page uses them.
