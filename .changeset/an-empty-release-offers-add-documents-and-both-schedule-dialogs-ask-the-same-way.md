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
---

In the admin, an empty release now says nothing has been added yet and, for people who may add to it, offers Add documents right there, opening the same picker as the release's own button. Scheduling a release and scheduling one document ask for the moment with one control: a date, a time, the searchable "Time zone" list with each zone's offset, and the quick choices "Tomorrow 09:00" and "Monday 09:00" in the chosen zone, which fill the date and time and leave both editable. The release dialog's free-text time zone box is gone. A release that has just run reads "just now" or "5 minutes ago" on the release page, the list, the board and the document's banner, instead of "in under a minute". Nothing stored changes, and the schedule routes take the same values as before.
