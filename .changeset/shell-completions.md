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

`nextly completion bash|zsh|fish|powershell` prints a shell completion script, with the line that installs it at its top (@experimental).

- Tab completes core's command words, a group's verbs (by its name or its singular), each command's flags and the global ones, and fixed values such as `--mode`'s and the shell names. Names that hold a colon, such as `migrate:status`, complete whole in bash too.
- The script asks the `nextly` that printed it, by its full path, for each answer, and treats every answer as a plain word: nothing it is given is run. A Tab press reads no project configuration or environment file and sends no usage data, so pressing Tab in a folder runs none of that folder's code.
- The bash script works on bash 3.2, the version macOS ships.
