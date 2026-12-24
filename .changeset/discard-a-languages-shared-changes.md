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

A language's pending change can now give back just its shared edits, so someone who may publish
that language alone can publish it.

- `DELETE .../versions/working-draft/shared-changes?locale=<language>` on an entry or a Single
  puts back the live value of each shared field the language's pending change edits, leaving the
  language's own values, live and the other languages as they are. It takes `_rev` or
  `_overwrite` in the query, and updating the language is enough.
- Only what the caller may write is put back: the values are built first and their field rules
  judge those very values. Kept whole, that is in the discarding language alone; kept by part,
  where the shared draft shows in every language, each configured language's rules are asked on
  its whole document, so a discard can be refused where a save in one language would pass. A
  field they may not write, or a field group kept per language, is left and named with its
  reason; one they may not read is counted, not named.
- A list keeping one structure in every language takes its live rows back, each with the
  language's text.
- Kept by part, the shared draft every language shares goes once nothing is left in it.
- A refused publish of one language now says to discard the shared changes first.
