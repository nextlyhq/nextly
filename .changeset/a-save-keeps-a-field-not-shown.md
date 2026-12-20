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

A save keeps a field the editor isn't shown. Where a field has its own read rule, such as an internal note or a price only admins may see, the entry and Single forms showed it empty, or with its default, and sent that with every save. Changing only the title then emptied the note, the price or the link, and turned a switch off. This affects a field directly on the entry or Single, for anyone who may change it but not read it.

The form now sends a field the server left out of its answer only once you have changed it. A required one no longer holds your save; the server still checks it. Recovery points leave such a field out, and restoring one recorded before this update doesn't empty it.

Saving several times in a row, or typing on right after a save, no longer empties a field group you haven't changed. A save's answer can leave such a group out, and until the page had read the content again, a later save sent it empty. A field you empty while a save is still on its way now stays emptied.

On SQLite and MySQL, publishing a Single's draft that holds a date no longer fails with an internal error. It failed where the publish didn't send the date again: in the admin's "choose what to publish" on a site with several languages, for every language at once, and over the API with the status alone. A translated date is now stored as a save stores it, too.

Not covered yet: a field with its own read rule inside a repeater's row or a list of field groups. A save still replaces its value. The fix for those follows. A field group you change again right after a save, before the page has read the content again, can still lose its other values.
