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

A function `defaultValue` now runs once per write: once for a field, once for each repeater row or field-group instance. On a collection create, earlier releases called it twice, once while judging what the caller may write and once to fill the entry, so a default that was not a pure function of its input, such as a generated code or a timestamp, ran twice, and its first call could be handed a constant default the caller may not write. Its `data` now holds the values the caller sent and every constant default, judged by the field access rules, and never another function default's result, whichever field is declared first. A constant default declared after it is now there too. `nextly.fields.check` fills a new entry's defaults the same way, so it still judges the values the save stores. A Single's own top-level defaults are filled as before, one at a time in the order they are declared.

A default that read another function default's result now reads that field as absent. Move such a value to a field-level `beforeChange` hook, which runs after every default is filled: give the field a constant default, such as `""`, so its hook runs, and build the value there from `data`.
