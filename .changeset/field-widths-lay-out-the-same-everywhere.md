---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/mcp": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

Field widths lay out the same way wherever the admin draws a form, and the Schema Builder's preview sits beside the field list when there is room.

- A field set to 50% takes half its row: in the entry editor at the top level, inside a group, inside repeating rows, and in a group inside repeating rows. A field inside repeating rows no longer gets its width applied twice.
- Fields flow in order; one that doesn't fit starts a new row. A group, repeating rows, blocks, a component and rich text always take a whole row.
- When the form itself is narrower than 640 px, every field is full width, one under another, whatever the window's width.
- One table of cases (widths in, rows out), `packages/admin/src/lib/forms/field-width-cases.json`, holds the rule. Each surface's layout test reads it by path.
- In the Schema Builder, "What editors see" shows as a column beside the field list when the window has room for the list beside the preview and a docked field drawer. Otherwise it takes the list's place, with "Back to the fields". In that 360 px column, fields keep their widths side by side, as editors will see them on a wide form, rather than stacking.
