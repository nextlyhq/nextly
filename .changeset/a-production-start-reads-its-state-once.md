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

A production server reads its start-up state once, and later requests reuse it. Each collection, Single and field group read at start is reused by later lookups and by the background work the start leaves running. Whether each translated entity's translation table exists is settled from the start's own table listing, where a missing table used to be asked about again on every request that needed it. These are all kept until the server takes up a schema change another copy or a migration made, within the few seconds it already takes for any schema change. While a translation table is missing, the server looks for it again at most every 2 seconds, so one that `nextly migrate` makes is used without a restart; once none is missing, it stops looking. A plugin's stored settings are read once and reused: read again at once after a save in this server, and within two seconds of a save another copy of the app makes, the same bound general settings use. A development server reads all of these as before.
