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

`nextly commands` lists every command a project offers, and `nextly info` reports what a bug report needs (@experimental).

- `nextly commands` lists core's commands, the project's plugins' (read from their declarations, with nothing started and no database opened) and the commands not yet on the operation list, grouped, one line each. Outside a project it lists core's and says content and plugin commands appear inside one, exiting 0.
- `nextly commands --json` gives one document in which each command carries its ID, command words, old names, summary, description, input and output JSON Schemas, risk level, effects, doors, whether AI apps may see it, permission, examples, exit codes, docs link, source, stability and agent tool name. Its JSON Schema ships in the package as `schemas/commands/v1.json`, and a site's command door can serve the same document for the operations it runs.
- `nextly commands sites add` shows one command in full, its schemas included; `nextly commands sites` shows a group; `nextly commands --search migration` finds commands by their words, summary or description, best first.
- `nextly info` reports Nextly's version and each installed Nextly package's, Node, the package manager, the operating system, the configuration file, the mode, the database the run would use as its first line names it (never a user name or password), the plugins, and the collections and Singles counted. It opens no database and writes nothing.
- A bare `nextly` now shows the project and its database on one line, then the command groups (core's, then the plugins'), then how to get help and JSON, and exits 0, where it printed the full help and exited 1.
- A command's last argument may take every word left (`nextly commands [words...]`).
- A command that works only on project files (`commands`, `info`, `sites`, `telemetry`) given `--cwd` now reads that project's environment files too, as `whoami` and `media` already do, so `nextly info --cwd ../site` names that site's database.
- `nextly commands` finds a command by the words a group also answers to: `nextly commands site add` shows `sites add`.
