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

An entry or Single with a decimal number inside a field group can be saved again. Such a value (`dbType: "decimal"`) is read as text, and sending it back as it was read was refused with "must be a number", even when only the title had changed. In the admin, Save said "Not saved" until every decimal was typed again.

A save now takes that text, at every depth, and passes it to the database as written. The same number written another way, such as `1.25` and `"1.250000"`, is no change: it records no version and holds up no publish. On SQLite, this includes very small numbers such as `0.000012`, which it reads as `"1.2e-05"`: they couldn't be saved again either. A text that isn't a plain decimal is still refused, and the field's minimum and maximum still apply.

On MySQL, a number field's minimum or maximum beyond 9007199254740991, or below -9007199254740991, was ignored; it's checked now.
