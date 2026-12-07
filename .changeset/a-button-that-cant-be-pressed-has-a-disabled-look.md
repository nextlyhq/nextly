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

A Button can be set to "Disabled" (Content tab, "Visitors can't press it."), offered only while it has no link. It is then drawn as a real disabled `<button>`, and wears the values its styles set in a new style state, Disabled. The State menu offers Disabled on a Button and in a Button style's editor, and on no other block or style; while it is edited, the canvas shows the selected Button in its Disabled look. A link Button never wears it. On the editor's canvas a disabled Button is marked `aria-disabled` instead, so a click still selects it; the render context says it is the canvas with a new experimental `canvas` flag, which a preview of a working draft doesn't set.

The stored page format gains a fifth style state, `disabled` (`STYLE_STATES`), compiled to `:disabled, [aria-disabled="true"]` after the other states, so a disabled button the pointer is over still looks disabled. A block declares it may be disabled with `mayBeDisabled` (experimental), and saving refuses Disabled values on any other block, or in a page's own styles. Nothing stored changes, and a Button that isn't set to Disabled renders as before. An older version reading a page that uses Disabled writes nothing for it, with a warning, and refuses to save that page until the Disabled values are removed.
