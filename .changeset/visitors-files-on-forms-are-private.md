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

**Upgrading: files visitors send through a form are now private, and on a serverless host they need storage set up.** A visitor's file goes to the Form Builder's own `form-files` collection instead of the media library: no public address serves it, it is not in the media library or its picker, and staff open it only through Nextly's checked download, which records each download. On Vercel, Netlify, AWS Lambda or Cloud Run, give `form-files` a private storage: on Vercel a private Blob store (`vercelBlobStorage({ access: "private", ... })`, the home of every private collection), elsewhere an S3 or R2 bucket with no public URL (`s3Storage({ ..., collections: { "form-files": true } })` or `defaultForPrivateFiles: true`); until then file uploads on forms are refused with a 503 rather than lost or made public, the site's start log says what to add, and the Forms admin says so beside each file field. On a server with a lasting disk the files are kept in `.nextly/private`. Files sent before the upgrade stay in the media library and are kept, attached and deleted as before. `uploads.uploadCollection` is no longer read.

A submission's page shows each file as Private, with a download for people who may read submissions and hold `read-form-files` (the Admin, Editor, Author and Viewer roles do), and asks anyone else to ask an admin. "Add to media library…" copies a file into the media library for a person who may also add media. The upload route answers `fileId`; `mediaId` is kept as the same id, deprecated. Notifications attach the file itself.

For plugin authors (experimental): `ctx.files.storageOf(collection)` says where a plugin's private files are kept and whether that is the server's own disk, and a send may attach one of the plugin's own private files with `{ file: { collection, id } }`. A template's default attachments may not name a private file.
