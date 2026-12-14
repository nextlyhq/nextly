---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/mcp": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

The user fields page (Builders › User fields) draws the same field rows as the Schema Builder, instead of a table with separate pages to create and edit a field. A field is added through the shared field picker and edited in the shared settings drawer, which docks beside the list on a wide window, opens over it on a narrower one and fills the screen on a phone. Fields are reordered, turned off and on, and deleted from their row's menu, and every change waits until one Save sends them all, saying which, if any, could not be saved. Built-in fields and fields defined in code are shown read-only, saying where they are defined. A saved field's name and type stay fixed, as before.

The pages that created and edited one field at `/admin/builder/user-fields/create` and `/admin/builder/user-fields/edit/[id]` are gone: those addresses, and the older ones under `/admin/users/fields`, now lead to the user fields page.
