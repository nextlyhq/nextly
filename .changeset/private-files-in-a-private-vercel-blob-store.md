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

Private files can be kept in a private Vercel Blob store, and one storage plugin can take every private collection (experimental).

- `vercelBlobStorage({ access: "private" })` uses a private Blob store for collections of private files (`files: { visibility: "private" }`). Files are written with no public address and the shortest cache time Vercel Blob allows, read from the store itself rather than a cached copy, and reached only through Nextly's checked download. Upload links last at most five minutes and are bound to the file's key, its type and at most its size; download links last at most a minute. A private store refuses public uploads and public URLs. Keep media in your public store, as before: a Blob store's access is fixed when it is created.
- The adapter now authenticates with a store id and Vercel's OIDC token as well as a read-write token: `token`, then `storeId`, then `BLOB_READ_WRITE_TOKEN`, then the `BLOB_STORE_ID` Vercel adds when a store is connected. A store connected on Vercel needs no token. `@vercel/blob` is updated to 2.9.
- A storage plugin marked `defaultForPrivateFiles: true` takes every private collection no plugin lists, a plugin's own among them, in place of the local private folder. A private Vercel Blob store is marked so by default; `s3Storage` takes the option too. Two plugins marked so stop the app from starting, naming both.
- When a private collection lands on storage that cannot keep files private, the start is refused with that storage's own fix in the log (for S3, remove `publicUrl`; for Vercel Blob, use a private store).
- Fixed: two storage plugins of the same kind, such as two `s3Storage` entries for public media and private files, replaced one another, so the first one's client uploads stopped working. Both are kept now.
