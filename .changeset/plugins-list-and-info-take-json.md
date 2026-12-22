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

`nextly plugins list` and `nextly plugins info <name>` take `--json` and write one JSON document. `plugins list` also takes `--limit`, `--after`, `--all` and `--fields`, and its table now ends with how many plugins it shows and, when there are more, the command for the next page. `plugins info` prints the same details as before.

`nextly setup-token` is now `nextly setup token`, and it prints the setup token only when given `--reveal`. Without it, the command still replaces the token (or, with `--generate`, makes a value for `NEXTLY_SETUP_TOKEN`), then says where it was written and how to print one. It takes `--json`, whose document carries the token only with `--reveal`. `nextly setup-token` keeps working, hidden from help, and names the new command on standard error.
