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

New, experimental: `nextly users create --role admin --email <email>`, with `nextly users create-admin` as its alias, makes a site's first administrator from the terminal on a database on this machine, for an agent or a CI job that can't use the setup page. With the password in `NEXTLY_ADMIN_PASSWORD` it asks nothing and never prints the password. Without one, it makes the account with no password and prints a one-time sign-in link to the admin, where the person sets the password and then signs in as anyone does; the link works once, lasts an hour, and running the command again prints a new one in its place. The name, when not given, is the part of the email before the `@`.

Breaking for scripts: `nextly users:create-admin` and the new spellings refuse a database that isn't on this machine, with exit code 2 and `ADMIN_LIVE_DATABASE`, before connecting. A live site's first administrator is made on its setup page with its setup token, as before. `users:create-admin` no longer stops for a missing name or password, so `ADMIN_NAME_MISSING` and `ADMIN_PASSWORD_MISSING` are retired.

Before a database on this machine has an administrator, `nextly whoami` now answers that the command line acts as no one yet, naming the setup page and `nextly users create --role admin`, still with exit code 2, instead of the `FIRST_ADMIN_MISSING` refusal. That refusal, for the commands that need a person, names `nextly users create --role admin` too. A plugin may no longer be named `nextly`, in any letter case: that name is reserved for Nextly's own secrets, as `app` is for the site's permissions.
