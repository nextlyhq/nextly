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

A collection list can skip its total. The REST list takes `?count=none`, and the Direct API's `find` takes `count: "none"`. Such a list runs no count of the matching entries at all, which is the slowest part of a list on a large collection. The page reads one entry past its end, so `meta.hasNext` still says whether there is a next page.

The list's `meta` then carries `totalSkipped: true`, and `meta.total` is not a count but a lower bound: the entries before the page plus those read, or 0 for an empty page. Don't show it as a total. An empty page past the end keeps the page that was asked for, with `hasPrev` true. A list filtered by distance (`near` or `within`) keeps its exact total and has no marker.

`PaginationMeta` gains one optional field, `totalSkipped`; nothing is changed or removed. A list that doesn't ask, or asks for `count=exact` or `count=capped`, counts as before.
