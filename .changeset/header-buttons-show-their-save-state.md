---
"nextly": patch
"@nextlyhq/mcp": patch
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

While a site header or footer is edited in place, its own Save and Publish say where it stands on their buttons, as a page's do: Save reads "Save header", "Saving…", "Retry save" after a failure, or a quiet, still focusable "✓ Saved" with when it was saved in its tooltip; Publish reads "Publish header", "Publishing…" or a quiet "Published" once the live header matches. The page's Save and Publish rules, `saveButtonView` and `publishButtonView`, with their `SaveButtonInput`, `SaveButtonView`, `PublishButtonInput`, `PublishButtonView` and `DocumentLifecycle` types, are exported from `@nextlyhq/plugin-sdk/admin`, all experimental, so a Save and Publish that store something other than the document read their states by the same rules.
