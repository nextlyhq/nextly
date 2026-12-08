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

A background job and a scheduled release are each recorded in the activity log as one row, no longer a row per document they change. A job (other than the site's recurring sweeps) is recorded once, when it ends: done, failed for good or cancelled, as the person it runs as, or System, with its attempts and what every attempt changed, counted; the row is written in the transaction that ends the job. A scheduled release is recorded once, when it is published or stopped, as the release for the person who last scheduled it, with what every pass changed; each document keeps its own History. A job or release left waiting after changing something, and never finished, is recorded as stopped a week later.

A row made by the command line on a person's own machine now reads "…, on their own machine", the words the Door filter offers that door with, and an agent working through an API key whose maker and key are both gone reads "…, for a deleted API key" rather than "for Deleted user".

`JobsTx` (the jobs repository's transaction surface) gains `getDrizzle`, which every adapter transaction already has; a hand-written implementation must add it. `ReleasesRepository.markReleasesPublished` and `blockReleases` take an optional `runs`, and `applyDueReleases` an optional `runTarget` (additive).
