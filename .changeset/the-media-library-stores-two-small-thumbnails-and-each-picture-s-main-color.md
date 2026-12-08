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

Every image upload and Replace now also stores two small thumbnails for the media library, the whole image fitted inside a 96 px and a 320 px square as WebP with transparency kept, and records the picture's main color. They are made from the same single decode as the 480 px thumbnail, so an upload pays one more small resize, not another decode. They are the admin's own: no setting sizes them, the Direct API, populated upload fields, the public media route and the plugin SDK do not carry them, and only the admin's gated media route hands them out. Deleting an item, replacing its file and `nextly media orphans` remove them with its other files, on local disk, S3, Vercel Blob and UploadThing. Operators: three nullable columns are added to `media` (`thumbnail_96_url`, `thumbnail_320_url`, `main_color`); run `nextly migrate` before serving this version. Until it has run, every read of media fails with an unknown column: the media library, every page that populates an upload field, folders, deletes and `nextly media orphans` answer with an error, and an upload fails after storing its files. The 480 px thumbnail of a new upload is now turned upright as its EXIF orientation says, so a phone's portrait photo no longer shows on its side; thumbnails already stored are unchanged. Images uploaded earlier keep no library thumbnails until a later command makes them. A site without `sharp` stores uploads as before and logs one warning per server start at its first image upload, since the library then loads originals.
