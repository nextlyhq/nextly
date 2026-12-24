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

The REST routes of collection entries, Singles' documents, the signed-in caller (`/me`) and API keys are now declared once, in a table the router answers from, so an OpenAPI 3.1 document can be built that lists exactly what the router answers. No document is served yet. Every route keeps its path, method, answer and access, with two exceptions, both requests to paths that name no route of their own:

- `GET /collections/schema/entries/<id>` now reads entry `<id>` of a collection named `schema`, as its path reads. It used to read the schema of a collection named `entries`.
- `POST /collections/<slug>/entries/bulk-delete/…` and `…/entries/bulk-update/…`, followed by one of an entry's own actions (`duplicate`, `publish`, `unpublish`, `publish-all`, `unpublish-all`, `keep-current`, or a suggestion's `accept` or `dismiss`), no longer run the bulk write. They now run that action on an entry whose id is `bulk-delete` or `bulk-update`, which finds none, so nothing is written.

A `POST` to an entry's path ending in a name every JavaScript object inherits (`constructor`, `toString`, `__proto__`) is now refused as an unknown route; it used to reach the dispatcher with that inherited member in place of a method.
