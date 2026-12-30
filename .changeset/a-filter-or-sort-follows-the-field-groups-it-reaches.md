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

A filter or sort is judged by the field groups it reaches. One on a group or repeater whose field groups hold a password field is refused, and so is one naming a password of a field group placed directly on the entry (`card.pin`). The same goes for a field its caller's read rules keep back. Such a request answers 400 with the code FIELD_NOT_FILTERABLE or FIELD_NOT_SORTABLE, and an update or delete by query with such a filter writes nothing. A field whose read rule needs the entry to decide counts as kept back, and a field group that isn't registered counts as holding a password. A filter naming a field the field group doesn't have answers 400 with the code FILTER_UNKNOWN_FIELD, for trusted server code too, and where a field offers several field groups, those that have the field are asked. A plugin that sends a filter or sort of its own gets the same answers.
