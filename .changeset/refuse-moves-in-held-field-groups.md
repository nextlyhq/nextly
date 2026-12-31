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

Moving a field into, out of or between groups in a field group's own definition is now refused while that field group is placed inside a group or a repeater. The save went ahead before, in the Schema Builder and with `nextly migrate:create`, but the values stored in those places were not carried, so the field read as empty there. The message names each collection, Single or field group concerned, and nothing is changed. Field groups placed directly in an entity's fields move their fields with their values, as before.

If you already made such a move, the values it left behind are still in the database, at the field's old place inside the group or repeater, unless an entry has been saved without them since. To read them again, delete the field at its new place in the Schema Builder, add one with the same name and type at the old place, and save. Moving the field back is refused like any other move. Values stored at the new place do not follow the field back, so copy any you want to keep first.
