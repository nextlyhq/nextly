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

`nextly migrate:create` and `nextly migrate:check` refuse a configuration in which a permission the app declares would be stored under the same name as another, such as `read-internal` on `documents` and `read` on `internal-documents`; the check ends with exit code 2. The refusal names both permissions and who declares each. This holds for a project that has such a pair already too. Give the app's own permission another action or resource, then give the renamed permission to the roles that need it: they keep the old one. Where the app declares neither of the two, it is a warning.

A Schema Builder save refuses to make a collection or a Single whose built-in permissions would share a name with another permission.

`nextly migrate` ends with exit code 1 over such a pair as before, and says so as a mistake in the configuration, not as an unexpected error.
