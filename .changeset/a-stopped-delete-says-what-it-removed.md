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

A delete of several collections that stops part-way now says what became of each. One whose migration file failed is named as `unfinished`: it is off the list, but its table still stands, and the message gives the commands that finish it. On MySQL, where a table drop can't be undone, collections that are still listed but may have lost part of their content are named as `incomplete`, and deleting them again finishes. Deleting one collection says the same in its error.

On MySQL, such a stop could take one collection off the list while the others stayed, with its migration file withdrawn. The collections now leave the list together or not at all. And where a migration file fails, the permissions of the deleted collections are removed and their cached reads expired, which used to be skipped on every database.

In development, the Schema Builder now refuses to make a collection while a migration that has not run yet would drop one of its tables, and names the file. Made before, the next `nextly migrate` took the new collection's table with its entries.

`nextly prune` and `nextly db:sync --remove-orphaned` no longer drop a table that only has the name of a translations table while a collection that is still registered keeps its entries there. They leave the table and name it, and they also leave a removed collection whose table such a one has a foreign key to. The rest is dropped as before, with the same consent.

A database from an earlier version can hold a collection whose own table is where another one keeps its translations, such as `posts_locales` beside a translated `posts`. Both commands dropped that table with every translation of `posts`, and now leave the collection and name it. Deleting it in the Schema Builder did the same where no migration records it, and stopped half-way where one does; it is refused now before anything changes, and a bulk delete keeps it and deletes the others.
