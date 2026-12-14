---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/mcp": patch
---

`create-nextly-app` has a flag for every answer, so a script, a CI job or a coding agent can make any project the questions can: `--start`, `--host`, `--db`, `--features`, `--languages`, `--images`, `--agents`, `--agent-rules`, `--git`/`--no-git`, beside `--package-manager` and `--database-url`.

- `--dry-run` checks everything, the database connection included, and prints the plan and its warnings; it writes, installs and sends nothing.
- `--json` (or `NEXTLY_OUTPUT=json`) writes one JSON document to standard output, in the envelope the `nextly` CLI writes, with the setup plan, the project's folder and the next steps; everything else goes to standard error, and it never asks. A run refused or stopped part-way writes its document too.
- `--preset <name|file>` starts from a preset saved in your Nextly settings folder, or a team's preset file; any other flag wins. A preset carries a format version, and a key it doesn't know is refused. Its JSON Schema is published as `create-nextly-app/preset.schema.json`.
- Without a terminal, the output carries no colour or cursor codes, even with `CI` or `FORCE_COLOR` set.
- `-y` now plans a Website project with Page Builder, SEO and Forms. The Website start is not in this release yet, so for now a `-y` run still makes a Blank project and says so in one line; a script that wants Blank says `--start blank`.
- The old flags keep working for a few releases and print their new spelling once: `-t`/`--template blank|plugin` is `--start`, `-d`/`--database` is `--db` (`postgresql` is accepted for `postgres`), and `--no-skills` is `--agents none`. An old flag and a new one that disagree are refused, naming both.
- `-a`/`--approach` changes nothing now, and says why: code and the Schema Builder mix freely. The Blog template (`-t blog`) still reads it.
- Without a terminal, the missing-answers list names the new flags (`--start`, `--db`, `--agents`) and no longer asks for `--approach`.
