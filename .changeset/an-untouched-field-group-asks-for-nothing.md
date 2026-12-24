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

A field group that holds one instance, added to a collection or Single that already has entries, no longer blocks every save of those entries when one of its fields is required. An instance nobody filled in (each field at its declared default, or blank or unticked where it declares none, as the editor seeds it) counts as absent, so its fields' required rules apply once it holds a value, or always when the field placing the group is itself required. Every other rule still judges what it holds.

Earlier releases refused to hold such an instance, so no held change holds one with a required field left empty, with one exception: a change held before a field in it became required. Kept by part, that instance carries an id, and publishing it can still be refused for the field it leaves empty. Saving the change again in its language leaves the instance out, unless another language also holds a change for the document.

Kept by part, an instance filled in while held and then emptied again stays in the held change while another language holds any change for the document, so its publish is refused for the required fields it leaves empty: another language's text may sit on it.
