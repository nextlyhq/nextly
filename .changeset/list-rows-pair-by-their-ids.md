---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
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
"@nextlyhq/plugin-ai": patch
"@nextlyhq/plugin-accounts": patch
---

A list's rows now pair by their own ids, on a save, on a change held for publishing and on its publish:

- A row that only moved is the same row. A held change that adds a row at the front, or swaps two rows, now publishes rather than being refused for fields it never touched.
- A row sent without an id is the stored row it is identical to, at any position, in the values it carries, and otherwise a new row. It no longer takes the values of the stored row at its place, and a list sent back unchanged without ids, even by a writer who cannot see one of its fields, keeps its rows instead of growing. A held change whose rows were sent without ids now publishes exactly as its draft shows them, whoever publishes it.
- Removing a row or an instance whose protected fields hold no value (empty or absent) now publishes. Before, it was refused for those empty fields. A field holding any other value, an empty text among them, is still judged.
- Every new instance of a field-group list gets an id when the change is held, under either storage layout.

A list stored before its rows were given ids still pairs by place.
