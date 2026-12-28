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

In the page builder and other document views, saving the "Changes from your last visit" offer no longer loses that work when the copy changed after it was offered. Before, Save said "Your earlier changes weren't saved because this page changed after them" and closed the offer for the rest of the session, while the newest copy stayed hidden on the server. Now nothing is saved, and the offer opens again with the newest copy, its real age and one line on why. If someone saved the page in the meantime, the offer also warns that keeping the changes replaces theirs. Save and Discard work as before. An editor opened again on the same document, after a remount or after leaving the page and coming back, also asks the server for the copy again rather than offering the one it read minutes earlier, which had shown seconds-old work as "8 minutes ago".
