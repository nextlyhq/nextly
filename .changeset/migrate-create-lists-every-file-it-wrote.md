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
"@nextlyhq/plugin-ai": patch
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

`nextly migrate:create` ends a run by listing every file it wrote, each by its path from the project: the migration, its snapshot and every file written beside it, such as a translated collection's per-language table. Under each migration it names the entities the migration captures and what changed in each, a deletion and a settings-only change included, in the words `nextly migrate:check` uses. What a file drops is listed from the statements it holds, so a removed collection's translations table and many-to-many tables are named beside its own, and so are the rows a renamed field group moves and the conversion of a translated relation that changes between one entry and many. Files are listed in the order they run. A run with no pending schema changes says so, writes nothing and exits 0, and `migrate:create --help` now says that too. The paths it prints for `--blank` and `--record-snapshot` are relative to the project as well.

Every file the migration commands write is named in one style: the UTC time, then the name in lower-case words joined by single underscores. A translated entity whose slug has a hyphen now gets `<time>_create_localization_site_settings.sql` rather than `..._site-settings.sql`. Files already written keep their names.

`nextly migrate` records how long each migration file's statements took on its ledger row, so `migrate:status` shows an applied file's duration where it showed `-`. A file recorded as applied without running, because the database already held it, has no duration.

Compatibility: a script that read `Snapshot → <absolute path>` from `migrate:create`'s output should read the `Wrote N files:` list instead. `Created migration → <path>` stays, with the path from the project rather than absolute.
