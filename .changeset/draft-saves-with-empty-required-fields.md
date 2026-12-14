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

A draft can now be saved with a required field still empty, in every
collection with Draft/Published (`status: true`). Only publishing refuses it,
with a validation error naming each empty field, and the admin's Save Draft no
longer stops at an empty required field while Publish still points to it.
Every other rule still applies to what a draft holds: a field's type, format
and pattern, length and range, options, uniqueness and its own `validate`. A
write that puts the entry live, or saves an entry that is already live, is
held to `required` as before, and so is every save in a collection without
drafts.

So that the database accepts such a draft, the required fields of a
collection with drafts are now stored in columns that allow an empty value,
and `required` is checked when the entry is published. The schema plan makes
this change on its own after you upgrade: on a development start, or through
`nextly migrate:create` and `nextly migrate` in production. It changes only
the columns and never a stored row. Collections without drafts, and Singles,
keep their columns as they are.
