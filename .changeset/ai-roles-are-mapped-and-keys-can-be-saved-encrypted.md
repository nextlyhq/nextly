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

`@nextlyhq/plugin-ai`: each role (`fast`, `writer`, `vision`, `embedding`, `image`) can be mapped to a provider's model in the config or in the AI settings, the config winning; setting up a provider proposes a model for each role from a dated list shipped with the package, a model known to lack what a role needs is refused with the reason, and an unknown one is allowed as untested. A role may name a fallback on another provider, used only when the first can't be reached or fails in a way worth retrying, never when it refuses the key or the request; there is none by default. A provider's key still comes from the server first, and can now be saved in the AI settings encrypted under `NEXTLY_SECRET` (refused without it, and turned off with `storedKeys: false`), bound to its provider so it opens for no other. A saved key is never returned, logged, exported, backed up or handed to a task or plugin; only where it comes from and its last four characters are shown, and adding, replacing or removing it is recorded in the activity log. Run `nextly migrate` to add the `ai__keys` table.
