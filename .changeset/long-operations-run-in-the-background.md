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

Long operations now run in the background, and `nextly jobs` follows and steers them. A long operation's run is recorded on the site's run record, and its ID comes back at once; in the terminal the command waits and runs the run itself, with progress on standard error, unless given `--no-wait`. Ctrl+C stops waiting without cancelling the run, and prints the two commands that check and cancel it. `nextly jobs list`, `jobs get <id>`, `jobs cancel <id>` and `jobs resume <id>` read and steer runs: a person follows the runs of the operations they may run, or every run with `manage-background-jobs`. Runs started from the command line on your own machine are now recorded for the jobs runner, so a run you stop waiting for goes on wherever jobs run, and `nextly jobs resume` finishes it on your machine.
