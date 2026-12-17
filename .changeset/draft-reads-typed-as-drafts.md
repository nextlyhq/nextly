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

`nextly generate:types` now tells a draft from a published entry. A collection with `status: true` saves a draft with required fields still empty, so beside each such collection's interface the generated file has a draft interface (`PostsDraft` beside `Posts`) in which every field may be empty, named in `Config` under `collectionDrafts`. `find` and `findByID` return it from a read that can return a draft: `status: "draft"` or `"all"`, or `draft: true`. Published reads, reads that name no status, and every read of a collection without `status: true` are typed as before.

Published surface: `find` and `findByID` (on `Nextly`, the `nextly` object, the instance type and a job's content API) take a type parameter for `status`, and `findByID` one for `draft`, inferred from the call; type arguments written out must now name them too (`find<"posts", "published">`, as `find<"posts">` takes no `status`). `CollectionReadRow` and `StatusOption` are exported to name a read's row and its `status`. The generated `Config` gains `collectionDrafts` where a collection keeps drafts. After regenerating, code that reads a required field from a draft read, or passes `status` or `draft` from a variable or an arguments object that may name a draft, sees `null` in that field's type and has to handle it. A collection named like another's draft interface (`posts-draft` beside `posts` with drafts) is refused by the generator, naming both.
