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

A coding tool can look through the media library: `nextly mcp` gains the tool `list_media`, which lists the library's items by words, kind and folder, a page at a time. Each comes with its name, type, size, width and height, address, alt text, caption and folder. It only reads, as the person it works for, and needs the permission to read media (`read-media`).

`nextly media list` takes a folder's name as well as its ID, and gives each item's folder by name (`folderName`). A name that several folders have is refused with the path and ID of each, and a folder that doesn't exist is refused, where the answer was an empty list. In code, `nextly.media.folders.list` finds folders anywhere in the library with `ids` or `idOrName` (experimental).
