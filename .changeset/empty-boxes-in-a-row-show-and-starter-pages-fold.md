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

Empty Boxes side by side in a Row can be seen and clicked in the builder. An empty container now has a least width in the editor, enough for its dashed outline and its "＋ Add a block", never wider than what holds it; the published page adds no width. A Box added inside a Row, by a click or a drag from the Add panel, starts as "Fill" under "Inside its parent", so Boxes added side by side share the row evenly. An empty page's start area says "Add a saved section", and folds its starter pages behind one line, "Or start from a ready-made page (N)", which opens them in place; "Hide ready-made pages" folds them again, and the start area opens folded each time. The New page dialog's starter pages are unchanged.
