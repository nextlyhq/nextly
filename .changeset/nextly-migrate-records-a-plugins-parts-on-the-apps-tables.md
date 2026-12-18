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
"@nextlyhq/plugin-ai": patch
---

`nextly migrate`, and a production start that runs migrations, now record who added each hidden column, index and check on a collection's, Single's, field group's or core table, as a development push records it. A database set up by migrations alone therefore knows which parts a plugin built there, so the readers that keep a plugin's data once it leaves the configuration (the push, the core upgrade, the checks a change runs) find them. A database migrated before this release gets the record at its next `nextly migrate`, with no pending migration needed. `nextly plugins install`, which runs a plugin's own migrations alone, records none of them: the app's migrations make them. A row naming one plugin is never handed to another without a refusal, and `nextly migrate` never replaces a row already there: where another run recorded a different owner for the element after this one read the record, the row is left as it is and the run says so. A run that lost the schema lock before writing them writes none, and says so. Whether the database holds a part, and whether a row already names it, are judged as the database compares element names: exactly on PostgreSQL, folding only A to Z on SQLite, and without case on MySQL.

A plugin no longer in the configuration never counts as removing its own parts with the app's change, on every road: a Schema Builder save, a development push, `nextly migrate:create` and `nextly migrate` refuse a change that would take one, naming it. A plugin listed in the configuration that declares no schema now counts as configured: it has removed what it added, so a development push drops the parts its owner rows record on an entity's tables, asking for the data-loss consent where a column holds values. A plugin whose column depends on one of its options, say, loses that column when the option is turned off, as it would by stopping to declare it. The push no longer skips a change that only puts such a plugin back. `nextly migrate` refuses a plugin taking over another owner's recorded element before any file runs, also under the schema lock, and records a part only once the database holds it, also when a later file of the run fails. Its drift check leaves out owner-recorded elements on a table a file brings into the history, so a Schema Builder save's adopting file applies on a database that already holds the table.

`nextly plugins uninstall` now finishes where the plugin added a column or index to a collection's, Single's, field group's or core table, names what it leaves in place, after it finishes and in its dry run, and keeps the record that those parts are the plugin's, so a development push and the core upgrade keep them after that. Before, it was refused as having nothing to undo them. Removing them is left to the command that will remove a plugin's data.

No plugin version is stamped on what the app's migrations carry. `nextly prune` removes a plugin's collection that its still-configured plugin no longer declares, with the column or index the same plugin added to its table; another owner's part still refuses it, even where the plugin also declares an element of that name, and a plugin taken out of the configuration keeps its collection, as before. A file that drops a collection's table whole takes with it what a still-configured plugin no longer declares there. A Schema Builder save bringing a table no migration records up to date no longer offers to remove another owner's recorded column or index as something an earlier version left, and keeps them.
