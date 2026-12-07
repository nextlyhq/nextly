---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/mcp": patch
---

An audit record can now hold whether the approval request behind it was approved or refused, beside who decided it and where, ready for approval requests to record their decisions. A refused request ran nothing, so its decision belongs on the audit log as a record of its own; the activity log and Team activity list only what ran, approved requests among them ("Claude Code, for Sara Malik, approved on phone"). Records written before this hold no decision and read as approved, as before; `nextly migrate` adds the column.

The dashboard's activity read narrows to agents only (`agents=only`), to the agents that acted for one person (`for`), and to one door (`door`), beside the agent and session filters. A session id is matched in the spelling it is stored in for every caller.

A command-line sign-in or agent pass is now recorded by its own id. A name handed to the record of content events is checked for credentials there too, and malformed attribution is refused rather than failing the write it records.
