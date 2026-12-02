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

An item's own file now loads at `/api/media/<id>/raw` for every file type, not only fonts. Before, an SVG, PNG or GIF given by that address answered "Not found", so it was missing from pages. Fonts load as before, with no sign-in. Every other type loads for whoever may read the media item, as a resized copy does: on the public route, a visitor while the Public role may read media, which a new site's Public role can. A caller who may not read it gets the same "Not found" as an item that doesn't exist. The address is checked again on each use, and kept for a year only when it carries the file's current version (`?v=`).

Every address that serves a file from your site now sends the same safe headers: `X-Content-Type-Options: nosniff` on every file, and on an SVG `Content-Security-Policy: default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox`. An SVG opened directly runs no script and loads nothing. It's still shown, not downloaded, and `<img>` tags and CSS backgrounds draw it as before. `SVG_CSP_HEADER` from `nextly/storage` now holds this stricter policy (it was `script-src 'none'; style-src 'unsafe-inline'`). If you copy it into a CDN or a route of your own, you get the stricter policy too.

Uploads on local disk that Next.js serves itself, as static files, get these headers through the new `nextlyUploadHeaders()` from `nextly/next`. A new project has it in `next.config`, and `withNextly()` adds it. **An existing project that doesn't use `withNextly()` should add it**, in `next.config`: `async headers() { return [...nextlyUploadHeaders()]; }`, or add `...nextlyUploadHeaders()` to the list an existing `headers()` returns. Until it does, those files are served without the SVG policy (they're still sanitized when uploaded).
