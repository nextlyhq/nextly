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

The field settings drawer is laid out as the agreed board draws it:

- **The header** shows the field type box, its label, and on the line under it the plain type name and the field path (for example "Text · authors › name"), with Change type…, delete and close.
- **The General tab** reads: Label; "Name in the database and API", with Rename… beside it on a saved field; Help text; Required as a card saying what it stops; "Width in the form" as one row of six buttons (25%, 33%, 50%, 66%, 75%, 100%); then the default value.
- **The words** are "Help text" and "Translatable", as the field row badge says.
- **The condition picker** shows a chosen field on one line, with the full name in its tooltip.
- **Choices:** the options editor shows its captions above the options.
- **Per-surface help:** on the Schema Builder the help lines speak of editors and entries, on Forms of visitors and submissions, and on user fields of the user form.

The shared field settings panel gains two optional, experimental options for this: `words` on the surface configuration, for each surface wording, and `nameAction` on the panel, for a control beside the name.
