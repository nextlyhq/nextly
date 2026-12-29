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

`nextly jobs`, `approvals`, `api-keys request`, `plugins list`, `plugins info`, `plugins search`, `sites`, `telemetry`, `info`, `commands`, `completion`, `agents setup` and `upgrade` keep standard output for their result alone wherever a program reads it or a file keeps it, as they already did under `--json`. The lines a site prints as it starts, a command's progress and plugins' log lines go to standard error there, so `nextly jobs list > jobs.txt` keeps the list and nothing else. On a terminal everything is still shown together. `nextly upgrade` prints where the packages ended up, its notes and what to run next as its result, after the moves and the refresh of the coding tools it reports on the way. A script that read a progress or start line of these commands from standard output needs to read standard error too, for example with `2>&1`. Other commands, `nextly migrate` among them, print as they did.
