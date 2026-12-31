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

The Forms plugin's `formOverrides` and `formSubmissionOverrides` now work as documented, in both styles. `fields` given as a function of the default fields (`fields: ({ defaultFields }) => [...]`) was silently ignored: the forms and submissions collections kept only their own fields. It is now given each collection's own fields and its answer is the collection's whole field list. A list (`fields: [select({ ... }), text({ ... })]`) is still appended, as before.

Both styles now also type-check. The option's type intersected `fields` with the collection config's own, so TypeScript refused the function and the field helpers' results. `CollectionOverrides` now replaces the config's `fields` with its own, typed as `FieldConfig` (what the field helpers return), and `ResolvedCollectionOverrides` follows it.
