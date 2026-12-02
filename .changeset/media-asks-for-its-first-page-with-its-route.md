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
"@nextlyhq/mcp": patch
---

Media opens sooner. Its route asks for the first page of items as soon as Media is clicked (or a tab opens on it), beside the screen's code rather than after it, and the screen takes that answer instead of asking again; the folder Media opens on is kept where that early request can see it. Inside a folder, the folder's name and the trail to it come from the folder lists already loaded, with a folder they lack read by its id, instead of a request that also brought a page of the folder's files. The Page Builder's Design column now asks only about collection entry lists, not about Media, users or other admin lists: column providers are told whether a list is a collection's entry list (`ctx.collection`). A new screen keeps a permissions request already on its way rather than sending it again.
