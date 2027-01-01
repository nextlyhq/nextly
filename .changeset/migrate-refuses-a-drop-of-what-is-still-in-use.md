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

`nextly migrate`, and the migrations a production start runs, no longer drop a collection or Single that something still uses. A field that names it, a foreign key a plugin or the app declares into its tables, or a column or index a plugin added to them now stops the run before its first app migration. A field that only `nextly db:sync` added counts too. The message names each use and says what to remove first, as it does when `nextly migrate:create` or the Schema Builder refuses the same deletion. A run whose earlier migration removes the use still goes through, and so does a collection or Single dropped and made again later, whose new foreign key the database does not hold yet. A production start that runs migrations logs the refusal, drops nothing, and serves the database as it is.

This changes one case that used to apply: a hand-written drop with no snapshot beside it, of a collection another one's field still names, is now refused. Remove the field, or point it at another collection, in a migration before the drop.

A scheduled release holding a document of a collection or Single a migration has removed now stops before its time, at the next run of due releases, and its owner is told.

`nextly migrate:create` and `nextly migrate` print this refusal as `ENTITY_IN_USE`, with a docs page. `migrate:create` used to say that it stopped on an error Nextly did not expect, and to report it. Where the records of what is in use cannot be read, the code is `ENTITY_USES_UNREADABLE`.
