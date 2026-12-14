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

New uploads on local disk are kept in `.nextly/uploads`, outside `public/`, so Next.js never serves them as static files. Every request for one reaches your app's uploads route (`src/app/uploads/[...path]/route.ts`, which new projects already have), with the same headers and the same read check as `/api/media/<id>/raw`. Addresses don't change: a file is still at `/uploads/...`. **Persist and back up `.nextly/`.** It now holds your uploads as well as private files. In Docker, mount a volume at `.nextly/`.

**`/uploads/...` now honors `read-media`.** While the Public role holds it (the default), a file is served to anyone and cached for a year, as before. A site that removed `read-media` from the Public role stops serving its media to visitors there, which is what that permission means. A caller whose credential may read media, such as an API key, still gets the file, marked `Cache-Control: private, no-store` so no CDN keeps it. Anyone else gets "Not found".

Existing sites: nothing moves by itself. Files already in `public/uploads` keep working at their addresses, and new uploads keep going there until you move them with `nextly media move-uploads` (try `--dry-run` first). The move checks each copy by its SHA-256 before deleting the original. It keeps each file's modification time, so caches stay valid. It never replaces a different file, can be stopped and run again, and refuses to move files off a mounted disk. `nextly media move-uploads --back` moves them back. To keep uploads in `public/uploads` for good, set `localStorage({ basePath: "./public/uploads" })`.
