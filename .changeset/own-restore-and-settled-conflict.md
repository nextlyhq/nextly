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

Saving after you restore a version from History no longer replaces a colleague's newer change without asking. The editor took the next newer copy it read for your own restore, so when someone else saved the page after you restored, your unsaved edits moved onto their version and your save went over it. Only the copy at the version your restore made is now taken as yours; a save over anyone else's is refused, and you choose what to do. The opposite mistake is gone too: your next save after a restore is no longer refused as if someone else had changed the page, which happened when the restore landed in the same second as the save before it.

After a refused save, choosing "Save anyway" or "Load current version" now clears "Retry save" from the page builder's top bar. It used to stay there over a page with nothing left to save.
