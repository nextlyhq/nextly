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

**Upgrading: files visitors sent through a form before files were private now move out of the media library into private storage, on their own.** In the background, a few at a time, each file is copied into the Form Builder's private `form-files` collection, the copy is checked against the original by its SHA-256 hash, each submission's answer is pointed at the copy, and only then is the original deleted from the media library. An original your site uses elsewhere, such as on a page, stays in the media library, and the nightly pass deletes it once nothing uses it. A move that stops partway carries on from where it stopped, and a second run moves nothing. Nothing moves while the site cannot keep files privately. Files of a type that is never private (such as SVG or HTML), or larger than `uploads.maxFileSize`, stay in the media library.

The Submissions page shows what will move and what stays, before anything moves, says what to do about the files that stay, and offers **Move now** to people who may change forms. The server's log says how many files are left to move when the move first runs. `form-files` gains a `movedFrom` column (nullable, unique): run `nextly migrate:create` and `nextly migrate` (or `nextly db:sync` in development).

For plugin authors: `ctx.services.media.readBytes(mediaId, { maxBytes })` (experimental) reads a media item's stored file, refusing one over the cap before reading it.

**A sweep run now runs on nobody's request.** `ctx.services.jobs.runSweepNow` already left the route's caller behind; it now leaves the HTTP request behind too, as its documentation says and as a scheduled pass runs. Hooks inside a sweep started from a route no longer see that route's request (`req.http` is empty), so writes the sweep makes are judged as background work rather than as the request's.
