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

A command whose `DB_DIALECT` and `DATABASE_URL` name different databases now stops before it opens anything, with exit status 2 and `DATABASE_SETTINGS_DISAGREE`, naming both settings and how to fix them. Before, `DB_DIALECT=sqlite` with a `postgres://` address made the SQLite driver create a file named after the address, and the command then failed on it.

`nextly users create --role admin` prints only its own lines on standard output, so an agent can read the sign-in link there: the permission services' debug lines no longer appear without `--verbose`, and neither it nor `nextly db:sync` reports "Emptying the retired stored permission answers failed" any more. Both now lend their connection and logger to the services their permission writes go through, so those writes empty the retired stored answers and publish the role version, as they do in a running site.
