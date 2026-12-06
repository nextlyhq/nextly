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

Publishing a page now asks about the unpublished components and header & footer of every blocks field the entry stores, including one in a collapsed group or row, or beside the one open full screen. When Publish opens "Choose what to publish…" for several languages, the question is asked there, once, under the parts chosen ("3 components these languages use aren't published"), with "Publish them too" ticked, about every blocks field, in a repeater's rows too, whether or not it is open on screen; it is checked again on confirm, and if it can't be checked you can still publish. Plugins get new experimental admin APIs: useDocumentFieldsOfType reads every field of a type the document holds, store.beforeGoingLive runs a step right before the work goes live, usePublishPartsSection with useBeforePublishParts adds a section and a step to "Choose what to publish…", and registerFieldTypeCompanion draws a component once in each document editor whose fields include a type, drawn or not. readStoredFields also reads a field in a repeater's rows, each row by its index (`sections.2.body`); a conditional write still names no row.
