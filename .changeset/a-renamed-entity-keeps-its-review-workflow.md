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

Renaming a Schema Builder collection or Single (for a collection, through `DynamicCollectionService.updateCollectionMetadata` with a new `slug`) now takes its review workflow with it at once. The workflows are judged again once the rename commits, as after a Schema Builder save, so the workflow the entity names governs it under its new slug in the instance that made the rename, with no restart, and each document's review state and approval move with it. Other instances running at the time pick it up when they restart, and hold back publishing in the renamed collection or Single until then. A rename of an entity no workflow bears on judges nothing again.

Where the workflows in force have not been judged with a Schema Builder collection or Single under the slug it has now, while its own settings name a workflow, the publish gate holds its publishes back, and a change written straight to its live copy (a field rewrite), until that workflow takes effect, at the next start or Schema Builder save. A release's approval check holds such a document as the gate would refuse it, and a restore from the trash asks the same question before it brings an entry's review state into line: all three share one check.
