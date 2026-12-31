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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-ai": patch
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

Plugins can encrypt a secret they keep in their own tables, such as an API key, with `ctx.security.sealed` (experimental): `seal(value, path)` stores it under the site's `NEXTLY_SECRET`, bound to the plugin and the path, and `open(stored, path)` gives it back as a redacting `Secret`, saying when it was sealed under `NEXTLY_SECRET_PREVIOUS` and should be sealed again. `Secret`, `secret` and `isSecret` are now also exported from `nextly`; the plugin SDK re-exports the same class, so its API is unchanged. `PluginSecurityApi` gains a required `sealed` member, so a hand-built mock of it, or of `PluginContext`, needs one too; `createTestNextly` provides it.
