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

A background job and a scheduled release are each recorded in the activity log as one row, no longer a row per document they change. A job (other than the site's recurring sweeps) is recorded once, when it ends: done, failed for good or cancelled, as the person it runs as, or System, with its attempts and what every attempt changed, counted. A scheduled release is recorded once, when it is published or stopped, as the release for the person who last scheduled it, with what every pass changed; each document keeps its own History. A job cancelled or withdrawn while it waits for a retry, or a release stopped or cancelled from its screen after part of it went live, is recorded then, with what it had changed; one that changed nothing gets no row. The row's duration is the time the attempts or passes worked, not the waits between them. The row is written beside the job's or release's end, in a savepoint: a row the database refuses is logged as an error with the job's or release's id and the failure's code, and the job or release still ends, so a job is never run again for its record. What a job or release kept between attempts or passes, if it is deleted before it ends, is recorded as stopped by a start of the site a week later.

A row made by the command line on a person's own machine now reads "…, on their own machine", the words the Door filter offers that door with, and an agent working through an API key whose maker and key are both gone reads "…, for a deleted API key" rather than "for Deleted user". The first start's seed of the site's permissions and its first account reads "System set up the site's permissions" rather than "loaded sample content": its row's `run` is now `site-setup`.

`JobsTx` (the jobs repository's transaction surface) gains `getDrizzle`, which every adapter transaction already has, and the optional savepoint methods; a hand-written implementation must add `getDrizzle`. `ReleasesRepository.markReleasesPublished` and `blockReleases` take an optional `runs`, `applyDueReleases` an optional `runTarget`, and `MetaService` gains `upsert` (additive).
