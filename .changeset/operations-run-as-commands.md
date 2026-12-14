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
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/mcp": patch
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

Every operation on core's list is now a `nextly` command, run through the one run path on the person's machine as the person the command line's gate settled: the input checked against the operation's schema, the door, the person's permission, the plan and the approval rules, then the operation's own code, through the Direct API checked as that person. An operation's own input is typed as `--data <json>` and a flag per field its input schema publishes (`--title Spring`). `--dry-run` returns the plan and runs nothing; a refusal names what to fix and exits 2; input the schema refuses exits 1. A database that is not on this machine is refused naming `--site` (new `OPERATION_LIVE_DATABASE_REFUSED`), and `--site` or a deploy pipeline, which this version can't reach from the command line yet, end with 1 (new `OPERATION_DOOR_NOT_AVAILABLE`). The global `--site` flag is now declared, so a command that does not run on a site refuses it with exit 2. Core's list is still empty, so no command changes yet.
