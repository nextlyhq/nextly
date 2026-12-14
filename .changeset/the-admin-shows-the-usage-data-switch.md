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
"@nextlyhq/mcp": patch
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

The first-admin screen shows a "Share anonymous usage data" switch under the account fields, ticked by default, with one line on what is sent and a "What we collect" link to the docs. It starts unticked where the installer was told no for the project, and stays tickable, since that answer only sets where it starts. Where the server sets `NEXTLY_TELEMETRY_DISABLED` or `DO_NOT_TRACK`, it shows off and locked, naming the variable. The choice is stored when the account is made, after every check setup makes and before the account exists, so a refused setup changes nothing and a choice that cannot be stored fails setup with no account made. Settings › General has a "Usage data" section with the same switch, its line and "What we collect": it saves at once, shows off and locked while a server variable is set, and is read-only for someone who may not change general settings. Nothing is sent from a site yet, and the admin never sends usage data: a bundle check fails the build if the admin, the UI kit or the plugin SDK ever carries the sender.
