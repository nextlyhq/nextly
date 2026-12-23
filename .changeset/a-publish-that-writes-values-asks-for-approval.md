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

Under a workflow, a publish asks for approval whenever it puts something new live.

- A save that names `published` and also writes values is judged as putting those values live. Each part it writes needs an approval, or a publish without review with a reason. That holds even where the part is live and holds no pending draft, and for every door: a REST save, a batch save by ids, an update by query and the Direct API, trusted calls included.
- A one-language publish that writes a shared value is asked about the shared part too.
- A part published on its approval is judged again on what the publish wrote. Values the request sends beside the status must still match what was approved.
- A document that keeps no translations holds its pending draft in its shared part under per-language storage too. Its publish now waits for that draft's approval, and its workflow steps compare the version a read shows.
- A Single's save that names a status is refused by the publish permission before the workflow is asked, as an entry's save is.
- A field rewrite (`nextly.rewriteField`) that changes the live copy of a document under a workflow changes published content in place, which no approval covers. It is refused unless it names a publish without review, `withoutReview: { reason }`, which only a caller who may publish without review is let through on; it is recorded as a publish without review.

Behaviour change: under a workflow, a save naming `published` with values for a live part that holds no approval is refused, even where the values equal what is stored. Publish an approved draft with the status alone, or with the values it was approved with.
