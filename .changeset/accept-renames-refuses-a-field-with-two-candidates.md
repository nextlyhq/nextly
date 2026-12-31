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

`nextly migrate:create --accept-renames` no longer pairs removed and added fields by name order. Every field removed from a table was offered as a rename of every field added to it, and accepting them all kept the first of each in alphabetical order: removing `author` and `editor` and adding `writer` and `reviewer` renamed `author` to `reviewer` and `editor` to `writer`, each field's values under the other's name, with no word said. Now `--accept-renames` applies a rename only where it is the only pair for both of its fields; where a field could be renamed to more than one other, the run refuses and writes nothing (`FIELD_RENAME_AMBIGUOUS`), naming the pairs, as a field group's already did. The same holds for a translated field's column in its translations table.

At a terminal, a field an accepted answer has paired is not asked about again, and a pair whose field has more than one candidate now suggests no (a removed field and a new one) instead of a rename; a pair with one candidate on each side still suggests the rename. The "Renames accepted" count is now the renames the migration applies, translated fields included.
