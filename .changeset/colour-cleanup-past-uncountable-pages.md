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

The Colours tab's **Clean up unused colors** no longer waits on "Counting usage…" for good on a site with pages that can never be counted, such as one keeping a blocks field in a group inside a repeater. It reads those pages for your colours, for a few seconds at most, then lists the ones nothing uses, or says "Some pages can't be counted, so unused colors can't be listed safely." and removes nothing. The **Unused** filter says the same instead of counting for good. A variable's count says "Some pages can't be counted." or "No use found in the pages that can be counted" on such a site, and "Not counted yet" only while the pages are still being counted. For code using `@nextlyhq/builder/shell`: `VariablesAccess` takes an optional `uncounted` read and `VariableReach` an optional `counting`, both `@experimental`; the page builder plugin serves the read at `/variables/uncounted`.
