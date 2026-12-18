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

`nextly prune` keeps a collection a plugin contributed whenever the site's migration history still carries it, whatever that plugin's lifecycle state. A plugin fully uninstalled and then taken out of the config leaves its collections in the migration history, which `nextly migrate:create` keeps carrying; `nextly prune` dropped their tables on the one database it ran on, which then no longer matched its history. It now keeps them and asks the same question `migrate:create` asks: the newest snapshot, and for a snapshot written before snapshots named each entity's plugin, the database's registry rows. For a plugin already uninstalled it names each such collection with its plugin and says it stays until the plugin's data is dropped with `nextly plugins remove --data`, rather than offering an uninstall that has already run; a departed plugin not uninstalled is still named with the add-back-then-uninstall route. On a site that keeps no migration files, prune behaves as before.
