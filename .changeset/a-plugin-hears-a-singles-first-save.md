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

A plugin hears the first time someone saves a Single's document. `ctx.hooks.onSingleFirstSave` runs its `inTransaction` handler inside that save's transaction, and core emits `single.firstSaved` after it commits, each with the Single's `slug` and the document's `id`. Both are experimental.

Reading a Single stores its defaults, and is not a save: it tells nothing, and the first save after it is still told. A save kept as a draft counts, and so does publishing or unpublishing several languages at once.

**On an existing site:** where an earlier release stored a Single's document, or a script wrote it straight into the database, nothing says whether someone saved it before, so no plugin is told of it.

**Stored data:** the row a read stores a Single's defaults in now also records when it was stored, in a system column no answer returns. Who changed a document, its version and the check for conflicting saves are unchanged.

**Compatibility:** Additive. No column or migration is added. A handler for `afterCreate` still hears collection entries alone.
