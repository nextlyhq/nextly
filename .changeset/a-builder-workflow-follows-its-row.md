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

A Schema Builder collection's or Single's publishes wait for review when its registry row comes to name a review workflow, to keep the drafts that workflow needs, or to change what its own fields hold that kept that workflow from drafts (a password field, the field groups its fields allow, whether it is translated); on an instance that has not judged that row yet, they are held until the workflow takes effect at the next start or Schema Builder save. A change to the workflow, or to those settings, made through the exported collections service (`updateCollectionMetadata`) or the Single registry (`updateSingle`) takes effect in the process that made it; an update through either that makes such a change is refused with `SERVICE_UNAVAILABLE` while a migration or another schema change holds the schema lock, with nothing written: send it again once that ends. An update of a Schema Builder collection or Single through `updateCollectionMetadata` or `updateSingle`, a rename included, is refused with the Schema Builder's own message (``Saving `x` would leave `y` without its workflow `z` ``) where it would leave another collection or Single without its workflow, and a rename is refused where it would leave the renamed one without its own. The message of a schema change refused while the lock is held says that a migration or another schema change is running. A workflow fallback for a refused attachment names the rule that refuses it (`rule`: `drafts`, `fields` or `attachment`); TypeScript that extended `WorkflowFallback` extends `WorkflowFallbackBase`, which holds the fields every fallback records.

When a change to one Schema Builder collection or Single makes the workflow another one names usable, the permissions its steps ask for are created at once. One whose slug another permission still has is not created: the log names that permission and how to free the slug. An update of a Single through the Single registry is refused as not found where the Single was deleted and another registered under its slug while the update ran.
