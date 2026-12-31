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
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-ai": patch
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

A duplicate no longer copies the values its collection keeps unique, so the copy never collides with its source. A unique text that is required, or names the entry like a title, gets the first free copy of its value ("Spring sale (Copy)", then "Spring sale (Copy 2)"); any other unique value is cleared, and a required one of another kind is refused by its field's name. The slug is derived afresh, as before. `copyValue` and `firstFreeCopyValue` spell "a copy" once, exported from `nextly/config` and, as experimental, from `@nextlyhq/plugin-sdk`. A create's `beforeCreate` and `beforeChange` hooks are told the entry a duplicate copies (`copiedFrom`, experimental), set only from the core's own read of it.

Duplicating a collection template always makes a draft alternate of the same collection, with no address or default role of its own, named apart from the collection's other templates; its entries can pick it at once. It used to fail with "Validation failed."

When a duplicate is refused, its message names the field and why, rather than "Validation failed." alone.

A unique value kept per language, a translatable unique field or a collection's own translatable slug included, is now checked in the language being written, where it is stored, so a clash is refused with a field error where it used to reach the database. A duplicate copies its source's default language only. A one-to-one relationship is cleared in a copy, a field required through `validation: { required: true }` is treated as required, and a draft copy may leave a required unique value empty for its editor to fill.
