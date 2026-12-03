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

An entry's Design card no longer says "Every post uses it" while the posts aren't shown as pages. When a collection's template is published but the collection has no address, neither declared in code nor set on the template, the card now says the design is ready but no posts are shown as pages yet, because they have no address. Someone who may manage template routing gets "Set the address", which opens the template's form at its Address. Anyone else reads "Someone who manages template routing can set the address." An entry with its own design says the same. The Pages panel marks such a template "No address". A collection whose site shows its entries with a page of its own gets the card for that instead. The entry designs read's `meta` and each template of the Pages panel's templates read gain `address`, the collection's served address (experimental): the one declared in code, else the one stored on the template, else none. They are given only to someone who may read templates.
