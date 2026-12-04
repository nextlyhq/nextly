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

Private files now work on the local disk, and a plugin's collection can hold them (experimental).

- A collection with `files: { visibility: "private", ... }` and no storage plugin no longer stops the app from starting. Its files are kept in `.nextly/private` below the app's root, outside `public/`, so no public address ever serves them. Upload and download links point at one Nextly route, `/admin/api/files/local/:token`, signed with a key derived from `NEXTLY_SECRET`: an upload link lasts at most five minutes and takes exactly the size it was made for, and a download link lasts at most a minute. People still open files through the checked route, `/admin/api/files/:slug/:id/download`, under the collection's access rules. Back up `.nextly/private`, and keep `.nextly/` out of git (new apps already ignore it).
- A plugin's collection may declare `files` as an app's can. It gains the same file fields and is held to the same rules, whether written as a plain object or with `defineCollection`.
- A plugin with such a collection gets `ctx.files` (experimental): `store(collection, { bytes, filename, mimeType?, data? })` judges the bytes by the collection's `accept` and `maxSize` as an upload is judged and keeps them as a ready file, `read(collection, id)` answers a ready file's bytes, and `delete(collection, id)` removes the entry and its bytes. Only the plugin's own collections are accepted. `@nextlyhq/plugin-sdk` exports the types `PluginFilesApi`, `StoreFileInput`, `StoredFileInfo`, `StoredFileContent` and `CollectionFilesConfig`.
