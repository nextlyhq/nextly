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

A person's Retry or Cancel of a background job, and a person's change to a release, now write an activity row each, in the same transaction as the change: the change commits with its row or not at all. A Retry or Cancel that took effect is one row under "Background jobs", the person's, naming the job by its id and type, what was done (`retried`, `cancelled`, or `cancel-requested` for a job an attempt was running) and how many attempts the job had made; a request repeated after it took effect writes none. A Cancel of a job waiting for its retry is recorded twice, side by side: the person's row, and the job's run row with what its attempts changed. A release made, scheduled, rescheduled, published now or cancelled, and an entry or Single added to it, taken out of it or set to be published or unpublished by it, is one row under "Releases". A rename or new description, and a deletion, are now recorded in their own transaction too, rather than after they commit; a rename is one row naming the details that moved, naming the release by its id and title and the entry by its collection and id, never what it holds. A row naming an entry is shown only to a reader of releases who may also read that entry. The site's own trusted code writes none.

A row the database refuses fails the change. If the log is behind the code (`nextly migrate` has not run yet), the change is kept, the row is lost and a warning names it. Every change a person makes to a release now locks their account before the release's rows, as changes to people and their access do. The admin's Activity log words each new row ("retried a background job after 3 attempts", "added an entry in Blog posts to a release").
