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

A start names each code-first Single column an earlier release created with a leading underscore (a field `SiteTitle` stored as `_site_title`), which every read of that Single misses: the table, the field and the name it must be renamed to, or both names where both columns stand. For a translated field, read from its translations table, the leftover underscored column on the main table is named too, with what to check before agreeing to drop it: Nextly never wrote to it. It changes nothing. `nextly migrate`'s drift refusal and the development start's "needs your confirmation" message each add one line naming such a pair, and a drop of the translated field's leftover column is listed with why wherever its consent is asked: the development push, `nextly db:sync` and `nextly migrate`.
