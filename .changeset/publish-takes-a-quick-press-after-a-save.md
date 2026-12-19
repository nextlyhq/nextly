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

In the page builder, a quick click on Publish right after a Save counts. On a live page, Publish used to read "Published" for a moment after a Save, until the page had been read again, though the change just saved was still waiting to go live, and a click in that moment did nothing. It now keeps reading "Publish changes" throughout. A failed or refused Save, and a colleague's publish meanwhile, change it as before.

The same holds for a click on Publish or Save straight from a field in the block's settings. Leaving the field made the page look saved for a moment, so the button changed under the pointer and the click did nothing.

While Save or Publish has just changed its words or moved, a click, tap or pen press on it counts at once where that same button already stood. One on a spot that belonged to another button, or to nothing, a moment before is still ignored, as it can publish a page you meant to save. The arrow beside a button is judged on its own, and so is a review step: one that has just become another step is never taken by the second click of a double-click.
