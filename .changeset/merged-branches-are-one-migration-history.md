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

Migrations written on two branches are read as one history once the branches are merged. `nextly migrate:create --name record_merge` works out what both branches make together, so the migration it writes no longer repeats a change one of them already made: it holds only what the merged configuration adds, is often empty, and says `-- Records the merge.` in its header. Where the merged configuration no longer has one branch's change, the record removes it, with consent where that deletes data. `nextly migrate` checks each file against everything applied before it, so a third branch, or a branch named before one the database already has, is no longer refused as drift. A record an earlier release wrote is still accepted.

A site that runs migrations at start now stops, naming the files and the fix, when its migrations come from merged branches and no migration records the merge. Until now it logged the refusal and started on a database that lacked one branch's change. Run `nextly migrate:create --name record_merge` and commit the file before deploying; `nextly migrate:check` in CI finds a merge that needs it.
