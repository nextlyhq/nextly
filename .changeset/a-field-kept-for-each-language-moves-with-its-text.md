---
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/plugin-commerce": patch
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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

A field kept for each language moves into, out of and between groups with every language's text, in the Schema Builder and with `nextly migrate:create`: the move's migration file adds the translations column the group needs, copies each language's text, stops before it clears anything where a text did not arrive, and drops the column left empty, and its `DOWN` does the same the other way. A translated collection's other moves take their migration file too. A move in a change that turns translation on or off, or in which its group starts or stops keeping other text, is refused with the change to make first. The source text each translation was made from, and the media library's record of uses, move with the field. The review and `migrate:create` say how many pending translation suggestions and out-of-date marks a move leaves at the field's old place.
