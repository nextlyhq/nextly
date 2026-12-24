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

Deleting an entry also keeps in the trash the entries the database deletes with it, through a Schema Builder relation set to delete with its target (`cascade`), at every depth, so such a delete is no longer refused. One restore brings them all back, after the entry; a unique value of one of them taken since refuses the restore, naming it, and writes nothing. A delete that would take more than 500 entries, or reach more than 13 relations deep, is refused before anything is removed. Such a group is deleted, restored and emptied whole, so each needs the person's `delete-`, `restore-` or `empty-` permission on every collection in it; without one, nothing changes, and the refusal names none of them. For the other collections of a group, only the `restore-` and `empty-` permissions the trash made itself count: one made by hand or by a review workflow's step counts as not held, so the group's restore or emptying is refused until it is renamed or deleted. Emptying records each entry it removes in the activity log, those taken with the target included. The REST and Direct API docs also say what the permission write routes actually require.
