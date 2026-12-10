---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/mcp": patch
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

A start whose permissions are already in place expires no cached content. Checking a permission outside a transaction takes the cache gate only around a write it makes, so a check that finds the permission right writes nothing: the permission caches stay, no cached read of a collection or Single is expired, and no cache expiry row is written.

The ESLint plugin's plugin SDK stability record now lists the notice kinds plugins can define (`defineNoticeKind`, `NoticeKind`, `NoticeIntent`, `NoticeEmailTiming`, and the `notices` service), so the stability rule judges imports of them as it does every other SDK export.

Withdrawing the cache refresh queued ahead of a change to roles or permissions no longer races with itself. The row queued ahead of the change and the chain it begins were withdrawn at once, in two transactions that both reached that row, so which of them removed it, and whether its run was read and ended, depended on timing. The chain is now withdrawn first and the remaining rows after it, so a development start, or any change to grants, sends the same statements every time and never holds two transactions waiting on one job row.
