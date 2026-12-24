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
"@nextlyhq/plugin-ai": patch
"@nextlyhq/plugin-accounts": patch
---

Rows saved under an id that holds a control character or half of a character pair, before such ids were refused, keep working:

- Restoring from a backup or a version keeps such an id, field groups' instances included, and a held change keeps the ids it holds when it is published.
- Duplicating an entry gives the copy's row a fresh id instead of refusing it.
- Such an id stays the row's own wherever it was stored, so moving the row under another parent no longer refuses the save.

Field rules and lists:

- A field group's own rule that keeps a list from its writer means that list is never refused for its ids, as the entity's own rules already do.
- A copy of an instance, sent under a repeat of its id, takes nothing of the stored instance's protected values.
