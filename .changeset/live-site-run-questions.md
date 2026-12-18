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

A change you run on a live site from your own terminal now asks before it is sent. The command line asks the site for the run's plan with a dry run, prints it, and asks `Run this on <host>? [y/N]`; only `y` or `yes` runs it, and Enter, `n` and the end of input are no (exit 2, `SITE_RUN_DECLINED`, nothing sent to run). Ctrl-C at the question stops the command with 130, as at any other prompt, and sends nothing. Where the dry run fails, it says so in one line and asks on a summary of the command and its input, with secret-looking values shown as `[redacted]`. A run that removes content or media asks you to type the site's saved name instead.

Only a person's own change asks: reads and drafts ask nothing, a critical run still waits for the approval page, and agents (an agent pass or a coding agent) are not asked: a run with no terminal on standard input goes out on an agent pass, never your own sign-in. Your own change that can't be asked (output that isn't a terminal, CI, `--non-interactive`) is never sent unasked: it ends with 2, `SITE_RUN_CONFIRMATION_REQUIRED`, unless `--yes` answers it. Commands that can change something on a live site take `--yes`, which answers the y/N question; it never types the site's name (exit 1) and answers nothing for an agent (exit 2), both as `YES_NOT_ACCEPTED`. `--yes` on a command that can't change anything is refused as an unknown option, and on a run with no site it is refused with 2 (`INPUT_REFUSED`). The summary shown before the question takes a credential out of a longer value too, such as the password in an address. Under `--json` the question goes to standard error, and the document's new `declined` field is `true` when the run was answered no.
