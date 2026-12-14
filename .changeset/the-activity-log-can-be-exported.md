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

The activity log can be exported. Settings › Activity log has an Export button: its dialog exports the filtered view as CSV or JSON, shows progress, can be cancelled, and confirms how many rows the file holds. Behind it, `POST /api/activity-log/export` with `{ format: "csv" | "json", filters }` (the list's own filters), refused from another site like every session-signed write, streams every record the reader's filtered view holds, newest first, as a CSV file or as versioned JSON (`nextly-activity/1`, each record exactly as `GET /api/activity-log` answers it). The file is read a page at a time as it is sent, so memory stays bounded however long the log. CSV cells that could run as spreadsheet formulas are guarded, and only owners' exports carry IP addresses and browsers. Only a person signed in to the admin with View activity log may export; an API key is refused.

Each export is recorded, before the first byte is sent, as an **Activity log exported** security record holding the format and the filters. Owners see every export record, and everyone else their own only. A CSV can't show whether rows were left out or the file was cut short; JSON can.
