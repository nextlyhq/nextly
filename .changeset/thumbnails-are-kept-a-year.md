---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/mcp": patch
---

Thumbnails are kept by browsers for a year, so reloading the media library, or coming back to it, downloads none of the thumbnails it already showed.

- On local disk, the admin's media route sends `Cache-Control: private, max-age=31536000, immutable` for a file under the unique name an upload gives it, wherever it is kept, `.nextly/uploads` or an earlier release's `public/uploads`. A file you put in the uploads folder yourself is still revalidated on each use (`private, max-age=0, must-revalidate`). These answers are private: no shared cache or CDN keeps them. Someone whose permission to read media is taken away, or who signs out of a shared computer, leaves what their browser already holds there until its cache is cleared.
- On S3, the three thumbnails of an image (the 480 px one and the two library ones) are stored with `public, max-age=31536000, immutable` when `cacheControl` names only a lifetime and a scope, as the default does, and with `private, max-age=31536000, immutable` when it is private. A `cacheControl` with any other directive (`no-store`, `no-cache`, `must-revalidate`, `s-maxage`, `no-transform`, `stale-while-revalidate` and so on) is kept exactly as it is. Originals keep `cacheControl`.
- On Vercel Blob, thumbnails are stored with `cacheControlMaxAge` of a year, whatever it is set to, unless `addRandomSuffix` is `false`: then a path can be reused, and thumbnails keep `cacheControlMaxAge`. Vercel Blob can't mark a file `immutable`, so Firefox still asks again for each one on a reload.
- UploadThing keeps the headers it sets.

For storage adapter authors: `UploadOptions` has a new optional `immutable` flag, set when a file is never rewritten. An adapter that gives each upload a key of its own and stores a cache header with each file can store a year and `immutable` for it; an adapter that ignores the flag keeps working as before.

The media storage guide says what to set for thumbnails when a CDN in front of your storage sets its own headers.
