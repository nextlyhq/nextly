---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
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
---

An activity row for a save of an entry or a Single now names only the fields a person changed. The columns the write sets by itself, the save time (`updatedAt`), the creation time and the first-publication time, are no longer named, so a plain title save reads as a change to the title alone. Which columns those are comes from the one declaration of the columns no request may write, per kind of document: a Single that declares its own `createdBy` field still has it named. A save that changed nothing but those columns names no fields.

Saving a role in the admin no longer rewrites an empty description. The role was loaded with a placeholder ("Role with level 0") standing in for its empty description, which the form then saved back, so renaming a role changed its description too. The stored description is now kept as it is, and the roles list shows "No description" where there is none.
