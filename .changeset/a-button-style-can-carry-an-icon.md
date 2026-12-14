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

A button style can carry an icon, so "Primary with arrow" is one style. In Design › Styles › Button, a style's editor sets its Icon and Place in Style › Icon, above Size and Gap, and the style's sample shows it. Every Button wearing the style shows its icon, on the canvas, in a preview and on the published page, unless the Button sets its own icon, which wins, or turns on its new "No icon" (shown under Icon while its style carries one). Changing a style's icon and saving it shows the new icon on every published page whose buttons wear the style, as any style change does. Duplicating a style keeps its icon, and the files that carry a component, pattern or Layout to another site carry its styles' icons too. Button styles without an icon, and the Buttons wearing them, render exactly as before.

Stored data: a block style in the site style's `classes` gains two optional fields, `icon` (an icon id, such as `lucide:arrow-right`) and `iconPlace` (`before`, or absent for after the text). A save refuses an icon that isn't an icon id, a place that is neither, and an icon on a shared style. A Button may store `icon: "none"` for "No icon". An older Nextly keeps both fields as stored and ignores them: its buttons draw no style icon, and a Button set to "No icon" draws none. Importing a file with icons into an older Nextly ignores them too.

For block authors (experimental): `drawnIcon` and `styleIconsOf` from `@nextlyhq/blocks-engine` say which icon a block draws from its own props and the styles it wears, and `PageContext.styleIcon` hands a block the icon its styles give it.
