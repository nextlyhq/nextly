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

`nextly media make-thumbnails` gives images uploaded before the media library's thumbnails existed their two library thumbnails (96 px and 320 px, WebP) and their main color, made from each image's original as an upload makes them. Run it once after `nextly migrate`; `--dry-run` says how many images lack them and changes nothing. It reads the library 50 items at a time and works through one image at a time, so its memory stays flat. An image that has one of the two is given only the other, an image that has both is not touched (its main color is filled in only alongside a missing thumbnail), and the 480 px thumbnail is never remade. An image replaced or deleted while it runs keeps nothing of the run. An image it cannot do (its original missing or unreadable, past the 50-megapixel limit, or its thumbnails not made, stored or recorded) is named with why and left as it was, the run goes on, and the command ends with exit code 1; an image in a format `sharp` cannot read is listed apart as skipped and leaves the exit code alone. Running it again does only the images still lacking them. Without `sharp` it refuses to start and says how to add it. It needs `update-media` where the database is on this machine.
