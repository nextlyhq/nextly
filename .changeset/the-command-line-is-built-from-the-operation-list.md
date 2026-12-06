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

When a coding agent runs `nextly` (it sets `AI_AGENT`, or another marker Nextly's telemetry already recognises), the command line no longer waits for an answer, even at a terminal: a command that needs one stops before changing anything and names the flag that gives it, as with `--non-interactive`. A command that can write JSON also prints one line on standard error saying `--json` is there. The output itself stays text: JSON is written only with `--json` or `NEXTLY_OUTPUT=json`, and detection never allows or refuses anything.

Behind that, and not yet used by any command (experimental): the command line can build its commands from Nextly's list of operations. Each built command follows one grammar (`nextly <noun> <verb>`, plural groups with a singular alias), gets a verb-first agent tool name (`create_posts`), takes `--json` and writes one versioned JSON document, lists its exit codes in its help (5 means waiting for a person's approval), takes one shared set of flags, and keeps an old name working, hidden from help, with a one-line notice. Every command you use today is still registered as before.
