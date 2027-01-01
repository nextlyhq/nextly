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

A hand-written migration that changes the schema, and that no snapshot accounts for, makes the migration history unverifiable. A migration written with `nextly migrate:create --blank` has no snapshot of its own, so the newest snapshot does not hold what it makes. Compared with that snapshot, the configuration could list what the migration already makes as a change no migration records, and the next `nextly migrate:create` would write it a second time. While such a migration is in the folder, whatever order the files' names sort in:

- `nextly migrate:check` names each one by the file that runs on the project's database, lists no pending schema change, and exits 2 with `MIGRATION_HISTORY_UNVERIFIABLE`.
- `nextly migrate:create` writes nothing, says "Nothing was written.", and exits 1. `--blank` still writes a blank migration.
- `nextly migrate`, the production start and `nextly migrate:fresh` go on, with a warning that names each one and says that changes with no migration are not looked for. What `nextly plugins add` says comes next gives the same warning.

A snapshot accounts for a hand-written migration only by naming it in a new optional field, `accountsFor`, with a hash of each of its files. One edited afterwards is named again, and the command says how to put that right. Snapshots written before this release have no such field, so they account for none: a project that has a schema-changing hand-written migration is reported as unverifiable once it upgrades. **Run `nextly migrations snapshot` once after upgrading such a project, and commit the files it writes.** Until then, `nextly migrate` and the production start do not refuse a change in the configuration that has no migration, as they otherwise do. A hand-written migration that only changes rows (`INSERT`, `UPDATE` and `DELETE`) never makes the history unverifiable. Any other statement, one that can't be classified included, counts as changing the schema.

`nextly migrations snapshot` is new. It names each such migration and every difference between the newest snapshot and the configuration, then asks whether those migrations make exactly them. Answered yes, or given `--yes`, it writes a migration that changes nothing beside a snapshot that accounts for them. It changes no existing migration file, opens no database and needs no `DATABASE_URL`. Answered no, it writes nothing and exits 2 with `RUN_DECLINED`. With `--json`, with no terminal or run by a coding agent, and without `--yes`, it writes nothing and exits 2 with `RUN_CONFIRMATION_REQUIRED`, naming `--yes`. With nothing to record it says so and exits 0. `--dry-run` shows what it would record and asks nothing.
