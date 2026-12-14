---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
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

In the Page Builder's right panel, a list item with no text shows a muted "Empty item" in its field. The word is the panel's only: the list stores empty text, and the published page never shows it.

A list item now moves by dragging its handle as well as by Move up and Move down. However it moves, it is highlighted for a moment at its new place and screen readers hear "Moved to position N", so swapping two items that look alike can be seen and heard. Focus stays on the moved item, so pressing Move down again keeps moving it.

Names you type show exactly as typed: a color group's heading in Design › Colors and in the color picker reads "Brand", not "BRAND", as does a collection's name in the link picker and a component's name in a placement's heading. The editor's own small section labels keep their capitals.
