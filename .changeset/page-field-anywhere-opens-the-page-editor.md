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

An entry of a collection, or a Single, with a Page Builder field opens in the page editor wherever the field sits: first, last, after other fields or inside an unnamed group. Before, only a collection whose first field after the title was a Page Builder field opened there; any other opened the form. Every way in follows it: a list row, the row menu's Edit, the dashboard's cards, the sidebar's Singles and the admin's search. A reader who may not edit the entry, or one opening it in another language, still gets the form.

"+ New" on such a collection asks only for the title, makes a draft and opens it in the page editor. Nothing asks for the form to be filled in or saved first.

A collection or Single with more than one Page Builder field names the one its entries open on with the new, experimental `admin.mainField` option (for example `admin: { mainField: "body" }`). Startup is refused when it has several and names none, or names a field that isn't one of them, and the message names the collection and its fields. A collection made in the Schema Builder with several such fields opens in the page editor, which asks which field to edit.

The Page Builder's own Components, Sections and Templates lists open their entries in the page editor too, where they are designed.

To keep a collection's entries opening in the form, as before, set `admin: { opensIn: "form" }` on it. A collection with several Page Builder fields still names one with `admin.mainField`, since the page editor opens on it.
