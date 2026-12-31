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

Deleting a user keeps the media they uploaded and the media folders they made, whatever removes the user, a direct delete in the database included. The uploader or creator becomes empty, and a folder keeps its subfolders, other people's included, and the media filed in them. Before, the database deleted a user's folders and every subfolder under them, and on any path but Nextly's own user delete, their media too.

On an existing database a development start or `npx nextly db:sync` changes the two delete rules, and on a live site `nextly migrate` does, keeping every row and value. Until it has run, Nextly's own user delete refuses to delete a user who made folders, rather than deleting them, and the log says to run `nextly migrate`.

On PostgreSQL, `nextly migrate` checks the two keys again against every media item and folder as it changes them, which briefly blocks writes to media on a large site while it runs.

On PostgreSQL and MySQL, `nextly migrate` also puts either key back where a table lacks it, as an upgrade stopped part-way on MySQL can leave it. An uploader or creator naming a user who no longer exists is emptied first; `nextly migrate --dry-run` says how many. A database that refuses the key still gets the rest of the upgrade.

A folder made with no signed-in user records no creator, where it recorded `anonymous`, a user that does not exist.

`MediaFolder.createdBy` is now `string | null`, in nextly's types and the admin's: code that reads it handles a folder with no creator, as it already handles a media item with no `uploadedBy`.
