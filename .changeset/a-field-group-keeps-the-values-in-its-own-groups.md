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
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

A field group keeps the values in its own groups and repeaters when the document is saved. A save that sent a field group placed directly on an entry or a Single, as the admin's form does when only the title was changed, emptied two things inside a group or repeater of that field group, whatever the group or repeater is called, on sites of one language too: a `password` field, and a protected value, one whose `update` rule refuses the person who saves. Nothing said so. A password in a group or repeater of a Single itself also stopped working after a save by somebody who may not change it. And a client that sent a repeater of a field group back unchanged, but without its rows' `id`, lost the text those rows have in the other languages.

What was emptied stays empty after you update. Set each such password again. Somebody who may change a protected value types it again, or restores a version from before that save and publishes it; a restore brings back everything that version held.

If your code sends a repeater of a field group without its rows' `id`, a row that holds a password and has another value changed is now refused with `ROW_ID_REQUIRED`, as everywhere else. Send each row's `id` from your last read. The admin always sends it, except for a repeater that declares a field of its own named `id`.
