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

`@nextlyhq/storage-uploadthing` is no longer maintained and is removed. The `uploadthing` library it was built on has had no release since August 2025 and pins versions of `effect` and `@effect/platform` with published security advisories, which every site using the adapter inherited and no update of ours could fix.

Move media to the S3 adapter, `@nextlyhq/storage-s3`, which also covers S3-compatible services such as Cloudflare R2, or to the Vercel Blob adapter, `@nextlyhq/storage-vercel-blob`: replace `uploadthingStorage()` in `nextly.config.ts` with `s3Storage()` or `vercelBlobStorage()`, and remove the package. Files already in UploadThing are not moved, and their URLs keep working while the files stay there. [Moving from UploadThing](https://nextlyhq.com/docs/guides/media-storage#moving-from-uploadthing) has the steps, and the [S3](https://nextlyhq.com/docs/guides/media-storage#s3-adapter) and [Vercel Blob](https://nextlyhq.com/docs/guides/media-storage#vercel-blob-adapter) sections have each adapter's settings.

- `getStorageFromEnv()` no longer reads `UPLOADTHING_TOKEN`. A site that set only that now falls back to local disk, so set `S3_BUCKET` and its variables, or `BLOB_READ_WRITE_TOKEN`, before deploying.
- `create-nextly-app --images` no longer accepts `uploadthing`, and the images question no longer offers it. A saved preset that names it is refused: choose another storage and save the preset again.
- `StorageType`, and so a storage plugin's `type`, no longer includes `"uploadthing"`.
