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
"@nextlyhq/storage-uploadthing": patch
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
"@nextlyhq/mcp": patch
---

The `nextly` command line acts as a real person on a database on your machine, rather than with trusted access. By default that is the earliest-created active super-admin; `nextly whoami --set <email>` chooses someone else for this project and database. The choice is kept in your own Nextly settings folder (`local-owners.json`), never in the project, so `git status` stays clean and each teammate acts as themselves. All of this is experimental.

- `nextly whoami` (experimental) prints `local · <database> · as <name> (<role>)`, the database named as the run's first line names it. Against a database that isn't on this machine it prints that it acts as no one there and exits 2.
- Before any administrator exists, only setup work runs against a local database (`nextly migrate`, `db:sync`, `build`, `users:create-admin` and the like). The commands that work on the site's data (`media orphans`, `media remove-sizes`, `media reindex-usage`, `events report`, `events abandon`, `webhooks:prune`, `i18n:restore`, `workflow:stranded`, `workflow:move-stranded`) stop with exit 2 and `FIRST_ADMIN_MISSING`, naming the admin's setup page and `nextly users:create-admin`.
- A chosen person who is deactivated, deleted or never finished signing up stops those commands with exit 2 and `LOCAL_OWNER_GONE`, naming `nextly whoami --set <email>`. The command line never falls back to someone else.
- `workflow:stranded` lists only the collections and Singles the person may read, and `workflow:move-stranded` needs their `update` permission on each collection and Single in its scope (`ACTING_PERSON_NOT_PERMITTED`). On a local database `--as` is now optional: each move is recorded as the person the command line acts as, and `--as` naming anyone else is refused (`MOVER_NOT_LOCAL_OWNER`). Against a database that isn't on this machine, `--as` is still required and works as before.
- New error codes, each with its docs page: `FIRST_ADMIN_MISSING`, `LOCAL_OWNER_GONE`, `LOCAL_OWNER_NOT_FOUND`, `LOCAL_OWNER_SETTINGS_UNREADABLE`, `ACTING_PERSON_NOT_PERMITTED`, `MOVER_NOT_LOCAL_OWNER`.
