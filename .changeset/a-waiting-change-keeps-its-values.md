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

`nextly migrate` and `nextly db:sync` leave the changes waiting on a published entry or Single as they were saved. After a text field had been taken out of a group, they took such a change for one an earlier release had stored. A build then stopped, asking for a confirmed backup to "split pending changes into shared and language drafts". Once that was confirmed, publishing the change could empty the numbers, dates, choices, relationships and images of that group in every language, or was refused over the group's list.

Changes an earlier release really stored that way are still brought up to date, and still ask for a backup first.

If your build stopped with that message, update and deploy again.

If the backup was confirmed, update, put the field back and deploy. Then open the history of each entry or Single that had unpublished changes, restore the version saved before that, and publish it, in every language that had changes. Restoring while the field is still out brings back everything but that field's own text.
