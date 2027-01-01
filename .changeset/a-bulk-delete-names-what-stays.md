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

Deleting several collections at once in the Schema Builder's list now deletes those that can go and names the others. One that is not there any more, replaced by another collection under the same address, defined in code by now, or used by something that stays, no longer stops the rest: it stays as it is, and the dialog says why. Only the deleted ones get a migration file and leave the definition file.

`POST /api/collections/schema/bulk-delete` does this for a list of `{ slug, id, createdAt }`, as the list of collections answers them, answering `{ message, items, errors }`. With `confirmedEntries`, a collection that holds another number of entries by now stays as well. Two collections whose tables hold foreign keys to each other still stop the whole delete. Deleting one collection, and `?together=`, still delete all of what they name or nothing.
