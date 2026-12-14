---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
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

Nothing changes for people yet. Core gains an internal write that the coming restore, archive import, `data pull`, `data push` and importers will use to put an entry or a Single back exactly as it was: its id, dates, author, status, revision and every language, and its version history. It is not part of REST, the Direct API or the plugin SDK.

The write still validates every value and judges field access, but runs no collection, Single or field hook. Over an entry the site still has, it keeps that entry's versions, adds the ones it lacks and records one more naming the restore. Its edit token moves past any a form opened before the restore could hold, so such a form can't save over the restored content, and each pending draft is kept in its history as a "Before restore" version before the restored content takes its place.

`nextly migrate` adds one nullable column, `import_run_id`, to the version history table (`nextly_versions`). It names the restore or import that recorded a version; every existing version reads as recorded by none and keeps its values.
