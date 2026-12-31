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

Upgrading a MySQL project with the Page Builder no longer stops at `nextly migrate` with a false "This would delete column dc_components.slug, dc_layouts.slug, dc_patterns.slug, dc_templates.slug" refusal. The upgrade file moved each slug to its exact collation with a statement that restated it NOT NULL before the next statement made it nullable, and a development start, which applies the schema before any migration runs, had already left the column nullable. `nextly migrate:create` now never makes a column NOT NULL in the collation step, and `nextly migrate` records the file without running it when the database already stands at its end. A change that does make a nullable column NOT NULL still asks consent, and is now listed as `column <table>.<column> made NOT NULL` with the count of its NULL values, rather than as the column deleted. An upgrade file already written by 0.0.2-alpha.90 and not yet applied keeps its old statement: delete it and its snapshot, and run `nextly migrate:create` again.
