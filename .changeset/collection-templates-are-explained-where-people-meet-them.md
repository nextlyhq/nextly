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

A post whose collection has no template yet now explains collection templates on its Design card: "Design: none yet", the line "Each post can have its own page on your site, all with one shared design. Design it once, and every post follows.", a small picture (the post's form, a shared design, and the post's page at the collection's address, such as /blog/hello) and "Design how each post looks", which makes the template and opens it. The card now shows only where the collection has pages: its address is declared in code (the page builder's template address, or the collection's own public address), or it already has a template. Collections such as Categories and Tags no longer get a Design card. The Pages panel's empty Collection templates group shows the same picture and line, with "+ Design how each post looks" for each collection that has pages. "New collection template" lists the collections with pages first, then every other collection a template could serve under "Other collections", so a collection made in the Schema Builder can get its first template there. The entry designs read's `meta` gains `hasPages`, and the Pages panel's templates read gains `meta.withPages`, the readable collections that have pages, each with its served address (both experimental).
