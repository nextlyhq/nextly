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

The Translations rail item now opens the translation queue: every missing and out-of-date translatable field of one language, across collections and Singles, worked through in one run — a list of fields beside the field being written, its source beside the text, "Save and next" moving on with the keyboard, and the language, the filter and the selection in the address. Only what the reader may read is listed; a field a held draft stands in is not offered as missing; a translation whose recorded origin is gone is offered as "may be out of date"; and the pages follow a cursor that survives a save, past the five hundred documents the worklist's paging stopped at. The worklist page and its document list are gone; `GET /api/translations` is unchanged. Suggestions, glossary terms and style have their places in an item and stand empty until that work lands.
