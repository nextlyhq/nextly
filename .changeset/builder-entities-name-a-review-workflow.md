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

A collection or Single made in the Schema Builder can use a review workflow: the built-in "Review", any workflow your code attaches, or one listed under the new `workflows` option of `defineConfig`. The choice is saved in `ui-schema.json`, beside `status` and `versions`, and reaches production with the schema. Once attached it gets everything a workflow attached in code gets. If its workflow is later removed from code, or it stops keeping drafts, the site still starts, the collection has no workflow (its review state is removed and recorded), and `nextly build`, `nextly migrate:check` and the start-up log warn of it.

Settings now lists every workflow a collection or Single may use, one nothing attaches yet included, so its stages can be labelled before it is used. Two new routes serve the Schema Builder: `GET /admin/api/workflows/candidates` (the workflows it may name, for whoever may change a schema) and `GET /admin/api/workflows/fallbacks` (the collections and Singles whose workflow could not be used), also on the Direct API as `nextly.workflows.candidates` and `nextly.workflows.fallbacks`.

A review state now records which workflow it was written under, so a collection or Single moved to a workflow of another slug has its approvals withdrawn, even where both define the same stages and steps. The column is new and empty on existing rows, which read as the current workflow, so the upgrade withdraws nothing; `nextly migrate` adds it, and until then a start leaves review state as it is.

Nothing changes for existing sites: no collection gets a workflow it did not choose. The registry gains a nullable `workflow` column on every database, which `nextly migrate` adds.
