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

Entries whose field groups are declared with `fieldGroup` or `fieldGroups` can be restored from the trash again. Since alpha.90, a site that declares them that way, rather than with `component` or `components`, had the restore of every entry holding one refused, with a message saying the field had changed. The trash kept those entries whole, so after the update they come back as they were, in every language. Nothing was lost unless the trash was emptied by hand, which takes a person who may empty it: over the REST API, with `nextly trash empty` on their own machine's database, or in the site's own code through the Direct API. An entry still leaves the trash 30 days after its delete, so update, and restore what you need, before then.

Where a field really was renamed, removed or changed since the delete, the refusal now names the field and its field group, and says how to get the entry back.
