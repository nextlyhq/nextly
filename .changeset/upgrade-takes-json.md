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

`nextly upgrade` takes `--json` and writes one JSON document (`nextly.upgrade/1`): whether any package moved, the release every Nextly package is at, each package moved with the version it was at and the one it is at now, what else the run said, and the release notes link. The steps it says while the package manager installs go to standard error under `--json`. `--dry-run --json` carries the plan. Nothing else about the command changes: the same release is chosen, the same packages move with the same package manager, and a failed install puts the project back as before.

As text, `nextly upgrade` prints the same lines as before. `nextly upgrade --dry-run` lists the same moves, and the refusal a real run would make, under a plan line naming its level. `--site` is refused (exit 2): the command works on the project on this machine. The flags of the database work the command once did (`--confirm-backed-up`, `--force`, `--target-table-name`, `--reconcile-core`, `--accept-data-loss`, `--force-unlock`) are still accepted, hidden from help, and still end the run naming `nextly migrate`, having changed nothing.
