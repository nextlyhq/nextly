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

The page builder's "Preview this version" now shows the page inside the header, footer and components as the builder shows them: their latest saved drafts, never unsaved changes, and only drafts the person previewing may preview (anything else shows published). Pressing Preview while editing the header saves the header's draft first, without publishing it, and opens the preview with it, instead of a window that closes at once. Published pages, shared preview links, and every route without such a preview still show published headers, footers and components.

For developers (`@experimental`): a preview link can carry a signed "include embedded drafts" grant, asked for at the mint (`embeddedDrafts` on `POST /api/nextly/preview-links`, refused for a Single) and never on a shared link. `previewDraftGate()` passes it on as `embeddedDrafts.allows(collection, id)`, which asks, per embedded document and on every render, whether the person who made the link may preview that draft. `@nextlyhq/blocks-react` pages honour it with no change to a site using `previewDraftGate()`, on draft-mode requests only. `DocumentPreview.open` in `@nextlyhq/plugin-sdk/admin` takes an optional second argument, `{ embeddedDrafts }`; existing callers are unchanged.
