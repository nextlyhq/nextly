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

The Schema Builder offers a review workflow when a collection or Single is created: "Review workflow" sits in the create dialog's More options, right after Status, listing "No workflow", the built-in "Review" and each workflow your code defines. Choosing one turns on Status and Version history, which review needs, and keeps them on while it is chosen. In a collection's or Single's settings the same choice sits in Advanced, with the chosen workflow's stages shown read-only by the labels Settings › Workflows gives them; it is unavailable while drafts are off, and Save says what happens to the entries before a workflow is added, changed or removed.

A Builder collection whose workflow can't be used warns of it on the collection, with a way to choose another, and in Settings › Workflows. Settings › Workflows labels the built-in "Review" "Built in", lists a workflow nothing uses yet as "Not used yet", and marks each collection and Single using a workflow "Set in the Schema Builder" or "Defined in code".
