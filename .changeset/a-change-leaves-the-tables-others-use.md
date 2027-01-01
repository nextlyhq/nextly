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

Deleting a collection or Single, or changing a relationship field, no longer takes a table that something else still uses. Until now, two fields that stored their links in one table, or a collection whose own table had the name another's translations table would have, could lose rows that were not part of the change.

A delete leaves such a table with every row in it and names it in its answer, in `tablesLeft`, with what uses it where the caller may read that. `tablesAlsoNamed` lists a link table that did go, where a field that stays names it but could store nothing in it. Deleting a field group leaves such a table too. Where a table that stays holds a foreign key into a table that goes, the delete is refused and nothing is removed.

Two collections whose fields have the same name and point at each other may share one link table: it stays, with its links, until the last of the two fields is gone. Renaming one of them, or giving it a link table name of its own, is refused. So is any other field that would store its links in a table another field names; the message names that field if you may read it.
