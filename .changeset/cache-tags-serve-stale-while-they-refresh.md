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

`revalidateTag(tag, "max")`, and any profile with a positive `expire`, now serves stale while it refreshes with Nextly's cache handlers, on every instance: each entry carrying the tag is served as it was while a fresh copy renders in the background, until the profile's `expire` (seven days at most). `updateTag`, `{ expire: 0 }` and Nextly's own writes still expire at once. A site that calls `revalidateTag(tag, "max")` when content is deleted or unpublished, as some webhook examples do, now serves each cached entry of it once more on each instance while it refreshes: use `updateTag(tag)` or `revalidateTag(tag, { expire: 0 })` there, so the content is gone on the next request. The marks live in a new core table, `nextly_cache_tag_stale_marks`: run `nextly migrate` to add it. Until it exists, Nextly warns once and expires such tags at once, as before.
