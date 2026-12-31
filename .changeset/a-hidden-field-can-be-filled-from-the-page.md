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

A hidden field in the Forms plugin can now be filled from the page the form is sent from: a parameter of the page's address (a campaign's `utm_source`, for example), the page's path, title or whole address, or the page that sent the visitor there. In the form builder, a Hidden field's new **Value from** setting chooses it, and its value becomes the fallback sent when the page gives none or runs no JavaScript. In code, `hidden({ prefill: { source: "query", param: "utm_source" } })`. On page builder pages the plugin's page script fills it; a filled value keeps at most 2,000 characters, and a prefill that can't be read is refused when the form is saved.

A hidden field without a prefill now always sends its own value from a page builder page: a value posted for it is ignored, so a visitor can no longer change it.
