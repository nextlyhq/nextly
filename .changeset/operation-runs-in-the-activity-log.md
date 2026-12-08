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

Each run of an operation that is not a read, and not a dry run, is recorded in the Activity log as an "Operation runs" row (Data and system, read by whoever may read the site's settings): the operation, the plan it ran or was refused on (none for a run refused before it was planned, the fresh one for a run whose target changed since its plan), how it ended (`done`, `refused`, `out-of-date`, `held` or `failed`), its level, and for a run that did not go ahead, the error's code. The door the run came through is the row's attribution, spelled as every row spells doors. The row is a run (an export names it "Ran", and the dashboard's Team activity card leaves it out), and the admin words it "Sara Malik ran users.invite: done", "… refused (forbidden)" or "… held for approval". The audit log docs list it under Data and system, read with Read settings. A row names the person who asked and carries none of the input or of what the plan read. Every door now hands the run path where its rows go.
