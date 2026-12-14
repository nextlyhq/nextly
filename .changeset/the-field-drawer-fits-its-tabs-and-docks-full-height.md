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

The field settings drawer in the Schema Builder and the form editor shows all five tabs (General, Validation, Display, Conditions, Advanced) at once, with nothing scrolling sideways. On windows 1280px wide or more it is docked at the right edge, 480px wide, and runs the full height of the window, as long as the field list keeps at least 480px beside it. On narrower windows it opens over the list, which keeps its full width, and ✕ or Escape closes it. On a phone it is a full-screen sheet with a Back to fields control, and the tabs become one menu button naming the open tab. The user fields settings no longer show the Conditions and Advanced tabs, which had nothing in them.

`@nextlyhq/ui`'s `TabsList` gains an optional `fit` option (experimental, additive): every tab on one row at a compact spacing, or, where even that is too wide, one menu button naming the open tab. Existing uses, including `scrollable`, are unchanged. The shared field settings panel's surface configuration gains an optional, experimental `tabs` list, the tabs a surface fills.
