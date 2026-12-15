---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-ai": patch
---

A new project made by create-nextly-app now ends ready for its first deploy. Once its packages and features are installed, the project's own `nextly generate:types` and `nextly migrate:create initial` write its types and its first migration, and then, outside a git repository and without `--no-git`, a repository is made with a first commit holding every file the `.gitignore` admits; the `.env` file with the secret and any connection string is never in it. A SQLite project's `.gitignore` now lists the database file and its journal and WAL files, so the local database is never in it either. If the types or the migration cannot be written, the run stops with exit code 1, keeps the folder, makes no repository and names the commands that finish the project. If git is missing or has no name and email to commit with, the run leaves no repository, says why, names the commands and still exits 0. With `--skip-install` the run names every remaining step in order, from the install to the first commit. The next steps now cover the loop to the deploy: `nextly migrate:check` for the changes not yet in a migration, `nextly migrate:create` before deploying, committing the migrations folder, and the build's `nextly migrate`.
