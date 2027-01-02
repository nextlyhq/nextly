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

A command Nextly prints for you to paste is quoted for the shells of your system. On Windows a path, a version range or an option's value stands in double quotes, which the Command Prompt, PowerShell and Git Bash all read. This covers the line `nextly plugins add` and `nextly plugins update` print to apply a plan, the command for the next page of a list, `nextly agents setup` and the `nextly migrate:resolve` that a message about a missing snapshot names.

A value a shell could still act on, such as one with a line break or, on Windows, one with `$`, `%` or a double quote, is not printed in such a command. A placeholder like `<folder>` stands in its place, for you to fill in by hand.
