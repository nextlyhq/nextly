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

Taking a plugin out of your config never deletes its data, whichever road the change takes: a development start or configuration reload, `nextly db:sync` (`--remove-orphaned` included), `nextly migrate:create`, `nextly migrate`, `nextly migrate:check` or a deploy. Its collections, Singles and field groups keep their tables and rows, and its permissions (with their grants) and settings stay. `migrate:create` no longer writes a migration that drops them, even with `--accept-data-loss`, and `nextly migrate`, the production start's migrations and `migrate:check` no longer refuse the configuration as having changes with no migration. Each migration written from now on records which plugin contributes each entity, so this holds with no database too; for an older history, `migrate:create` and `nextly migrate` read it from the database. `nextly migrate`'s core upgrade keeps a column, index or check a plugin added to one of Nextly's own tables where the site's records name the plugin as its owner and no app migration wrote it. A kept entity is rebuilt from its recorded settings, so a departed plugin's own field type, a column or index added through a schema hook, and anything else an app migration wrote for the plugin, on its own collections or on Nextly's tables, are not carried yet: `migrate:check` reports them, `nextly migrate` refuses with unwritten changes rather than dropping them, and only `migrate:create` writes a change, with `--accept-data-loss` where it drops data. A partial or expression index on one of Nextly's own tables now keeps its predicate and expression through the core upgrade.

On a site that keeps migration files, `nextly migrate` records such a plugin as "removed from code, data kept", including a plugin taken out before this release, at the first `nextly migrate` after the upgrade. Added back, it is treated as after `nextly plugins uninstall --keep-data`: it is refused at start until `nextly plugins install <name>` reinstates it, which calls its `onInstall` again, which a deploy's build runs for each configured plugin, and it then finds its data. `nextly db:sync` and `nextly prune` now keep a departed plugin's collections, `--accept-data-loss` given or not, and name the way to remove its data: add the plugin back to your config, then run `nextly plugins uninstall <name>`. On a history written before migrations recorded each entity's plugin, `migrate:check` reads the plugin from the database `DATABASE_URL` reaches, as `migrate:create` does.
