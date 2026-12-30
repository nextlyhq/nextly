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

Saving an entry or a Single now answers with its field groups too. They were left out of the answer, though a save kept as a draft always had them. So the admin showed every field group empty right after a save, until it had read the page again. Changing a group in that moment emptied its other fields, and adding to a list that looked empty replaced everything in it.

A new instance in a list now has its id at once. Saving again keeps it, along with its text in other languages; before, a second save without the id stored it as a new one.

A save that left out a repeater or a group answered with its rows but without their texts. If that answer was sent back, or if somebody unpublished a document in the admin and saved again before the page had read it, those texts were deleted, without a message. The answer now holds every repeater and group whole, for entries and Singles. A Single's answer also has the translated fields the save didn't name.

Through the API, a create, an update and a saved Single answer with the field groups as a read of them would, in the language you saved. Fields you may not read and passwords are left out. A bulk update and a duplicated entry do the same. Hooks, webhooks and events get what they always did.

So these answers have new fields. If your API client refuses fields it does not know, or uses types written from an earlier answer, add the field groups there. Nothing was removed or renamed.
