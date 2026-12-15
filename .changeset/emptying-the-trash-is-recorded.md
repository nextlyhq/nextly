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

Emptying the trash, and the daily job that removes entries after 30 days, are now recorded in the activity log. Before, an entry removed from the trash for good left no record of who removed it or when. An emptying through the admin, REST, the Direct API or `nextly trash empty` records each entry it removed as a delete by whoever emptied it (a person, or an API key as the key), naming the entry's collection and id, titled by the label the trash kept, and marked `trash: "emptied"`; it keeps none of the entry's values. The daily job records one System row per batch it removes, under System runs, with how many entries it removed from each collection, which the Activity log names "Trash clean-up". The rows are written in the same transaction as the removal, so if a row cannot be written nothing is removed. An emptying that is refused or removes nothing, and a daily pass with nothing due, record nothing.
