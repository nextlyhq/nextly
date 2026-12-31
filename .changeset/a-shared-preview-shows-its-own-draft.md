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

A shared preview link now shows what it was made for, to anyone holding it, signed out. A link to a post drawn through its collection's page-builder template showed "Page not found"; it now shows the post's draft. And after opening a link to an unpublished page, the site's published posts showed "Page not found" in that browser until the preview ended; they now show as published. A link still opens only the one document it was made for, at its own address: every other page and post is shown as it is published.

For sites with their own preview gate: `previewDraftGate()` now also says where the link's document is served (`at`), from the same answer as the preview route's redirect. A site that gives `createPreviewRoute` its own `redirectTo` gives `previewDraftGate` the same one. A gate of a site's own that says no path is still taken where no document holds the path, and no longer anywhere else.
