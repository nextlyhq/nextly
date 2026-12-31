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

The admin's notice on a collection or Single removed from code now gives the right next step in three states it had no step for, or named the wrong one:

- **An attempt to apply the migration that drops it stopped part way, or is still running:** the notice names the migration and the two ways on, each with its own command: finish it by hand and record that with `nextly migrate:resolve --applied`, or reverse it and record that with `--failed-cleanup`. This is where `nextly migrate` itself refuses to go on. An attempt that PostgreSQL or SQLite undid whole is not one of these, and still says to run `nextly migrate`.
- **The migration dropped its table, and the retirement is not finished:** the notice names the migration and says to run `nextly migrate`, which finishes it. It was described as part-retired, with `nextly prune` as the step.
- **Its table was lost outside a migration:** the notice says so, names `nextly migrate:status`, whether or not an unapplied migration drops the table, and says that a backup is how to get the content back.

In each of these the list and edit screens show the notice in place of a failed read where the main table is gone, and the list screen gives a button back.

Every command in the notice, in every state, now has a button that copies it, and is written as a terminal in the project runs it: with `npx`, and with the name `migrate:create` needs.

**Fixed on SQLite:** a migration that rebuilds a removed entity's table (copies it, drops the old one and renames the copy) was taken for one that drops the entity. The notice could then name that migration as the one that retires it, or call an entity whose table was lost part-retired. A rebuild is no longer counted as a drop.

`removedFromCodeState`, on the collection and Single listings and schema reads, has three new values for `state`: `attempt-stopped` (with `migration` and `mainTablePresent`), `retirement-unfinished` (with `migration`) and `table-lost`.
