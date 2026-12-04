---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/mcp": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

A document a release publishes or takes down now names the release in its history. Its published or unpublished event records the release as its actor, by id and by the name the release had when it ran, for Publish now and for a scheduled run alike. The write still acts as the document's author and is checked exactly as before; only the recorded actor changes. Events recorded before this change keep the person they name.

The content events API (`@experimental`) now returns `actorKind: "release"` for such an event, where it returned the person the run acted for. A document's history read also adds `release` beside each of these events: `link`, whether the release still exists and the reader may read releases, and `startedBy`, who scheduled the run or pressed Publish now. A reader who may not read releases gets the release's name with `link: false` and `startedBy: null`.

In the admin, the History panel shows such a publish as the release's, with "Scheduled by …" or "Published now by …" under it, and the "Currently published" pin reads "By release “…”" instead of "Publisher not recorded".
