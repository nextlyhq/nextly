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

A collection's entries and a Single can be read from the terminal (experimental). `nextly content list --collection posts` lists the entries you may read, newest first, 20 a page and at most 100, with the total and the command for the next page; `--where` takes the REST API's JSON filter, and `--sort`, `--status`, `--locale`, `--fields`, `--after` and `--all` (up to 1,000 entries) work as their names say. `nextly content get <id> --collection posts` shows one entry, and `nextly content get --single site-settings` a Single; `--rich-text markdown` gives rich text as Markdown, and `--json` one JSON document. Both run on this machine or on a saved site with `--site`, as you or as your API key, and show only what you may read there: published entries unless `--status` asks for `draft` or `all`, links as IDs, and no hidden field. An entry that doesn't exist and one you may not read are answered alike. Neither changes anything. Inside a project, each collection and Single in your configuration has the same commands under its own name: `nextly posts list`, `nextly posts get <id>` and `nextly site-settings get`, with `--help` and `--site` as on any command. They follow the configuration on the next run, `nextly commands` lists them, and a misspelt name is answered with the nearest one. Where a name is already a command's, such as `jobs`, use `nextly content jobs list`, which works for every collection.
