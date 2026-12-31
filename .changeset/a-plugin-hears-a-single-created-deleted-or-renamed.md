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

A plugin hears a Single being created, deleted or renamed. `ctx.hooks.onSingleCreate`, `onSingleDelete` and `onSingleRename` run their `inTransaction` handler once per change, inside the transaction that makes it, and core emits `single.created`, `single.deleted` and `single.renamed` (`SingleEvents`) after the commit. A rename hands the slug and the label, each as `{ from, to }`. Each change is told once whichever way it is made: the Schema Builder, the schema API, code, or a migration applied where plugins are set up. A read, or a write that changes nothing, tells nothing.

A Single that a migration file's own SQL registers is told by `single.created` alone, and a label it changes by `single.renamed`, once the migration commits: no hook runs inside a migration's statements.

Plugins are told only in the process that makes the change. `nextly migrate` does not set plugins up, and a production boot applies its migrations before it does, so a Single a migration creates, renames or deletes there tells no plugin.

**Compatibility:** Additive, and experimental. A plugin can no longer emit an event whose name begins `single.`: core now owns that prefix, as it owns `user.`. No first-party plugin emits one.
