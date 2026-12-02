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

The field picker names and describes each core field type in plain words, wherever the picker offers it (the Schema Builder, the Form Builder and user fields): "Dropdown" (was Select), "Yes or no" (was Checkbox) and "Radio buttons" (was Radio), and lines such as "Pick one from a list you set" and "Headings, links and lists" in place of developer words. Searching the picker matches the start of a word in a type's name, description or search words, so "date" finds Date and not Email, while the words people already type (relationship, repeater, image, select, checkbox) still find their types. The Schema Builder's errors name a field by its label, adding its name in the database and API only where two fields share a label. Type ids, stored values and the catalog's shape are unchanged; only its names, descriptions and search words are.
