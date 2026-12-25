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

Restoring an entry from the trash brings its review state into line with the workflow its collection has now, in the same transaction, rather than at the next start. A workflow detached or switched to another while the entry was in the trash removes the state it was deleted with, so an approval the current workflow never gave can no longer publish it. A stage renamed or removed since is followed, and an approval given under an earlier definition of the workflow is withdrawn unless the workflow keeps approvals. Each entry the deletion took with it follows its own collection's workflow, and no other entry's review state is touched. Where the start could not read a Schema Builder registry, the restore leaves review states as kept, as that start does, for the next start or `nextly migrate` to follow.

A write that brings an entry back by its id, exactly as it was, now takes that entry's own record out of the trash, so the entry is no longer live and listed in the trash at once, and its history records it as restored from the trash. Where that entry's deletion took other entries with it, the write is refused with the new CLI error code `IN_TRASH_WITH_OTHERS` and nothing is written. An entry another entry's deletion took has no record of its own, so a write that brings it back writes it live while that record still keeps it, as before.
