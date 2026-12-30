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

The translation queue read, `GET /api/translations/fields`, now lists each missing or out-of-date
text of a document at any depth, a text inside a group, a repeater row or a component included,
and counts each filter from what the caller may read.

- `nextly/translation-queue-states` gains optional, `@experimental` members: `QueueUnit` and
  `QueueUnitState`, `units` on `QueueDocument`, and `QueueCounts` as `meta.counts` on
  `TranslationQueueResponse`. Nothing existing is renamed, retyped or removed.
- The first page of a run carries `meta.counts: { all, missing, outOfDate, exact }`, read over at
  most 500 documents. Where `exact` is false a count is a floor, which can be zero while work
  exists further back: show it as not fully counted, never as nothing to do.
- A page reads on past documents with no work until it holds its limit, reaches the end, or has
  read 500 rows, then returns a cursor; a page can come back short or empty with a cursor.
- A field whose texts nest is listed in `fields` only for work in texts the caller may read: a
  change to a text they may not read no longer marks the whole field out of date.
