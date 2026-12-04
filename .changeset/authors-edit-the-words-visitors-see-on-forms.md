---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/mcp": patch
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

Authors can now change, per language, the words a Forms form shows visitors that no form's
author wrote ("Submit", "Choose…", the required marks, the messages after sending, Other's
words and the reasons an answer is refused) in **Forms → Visitor words**, without code. Each
box shows its default as its placeholder, a word set in the `words` option is marked "Set in
code", and an empty box keeps the default. A saved word comes before the `words` option and
the plugin's own words, for the page's language only, and reaches every page that shows a
form on its next view. A word for a number of picks must keep its `{min}` and `{max}`.

The screen needs the new "Change the words visitors see on forms" permission
(`edit-form-words`), held by the Admin role. The words are kept in a new hidden
`form-visitor-words` Single: run `nextly migrate:create` and then `nextly migrate` (or
`nextly db:sync` in development). Until then forms keep the words they show today.
