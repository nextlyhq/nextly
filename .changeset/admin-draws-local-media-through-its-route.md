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

The admin now draws local media through its own media route, `/admin/api/media/file/uploads/...`, instead of the public `/uploads/...` address. Its session is scoped to `/admin` and never reaches `/uploads`. So the media library, upload fields, rich-text images, user avatars and the other admin screens keep showing images on a site whose visitors may not read media. The route checks that the signed-in person may read the file's collection, and its answers are kept privately.

Plugins can do the same with the new `adminMediaSrc(address)` from `@nextlyhq/plugin-sdk/admin` (experimental). It turns a stored media address into the one the admin draws from, and leaves an address on another host as it is. Stored addresses don't change.

A file another collection's local storage keeps is now served at its address only to whoever may read that collection (`read-<slug>`), not to anyone who may read media. Where one local storage holds several collections, the longest `prefix` the file's path starts with decides which collection it is; when that still leaves more than one, the reader must be able to read all of them.
