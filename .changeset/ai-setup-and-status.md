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
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-ai": patch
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

`nextly ai setup` adds AI to a project in one command: `@nextlyhq/plugin-ai` with `nextly plugins add`'s own plan where the project doesn't have it, the provider's key (from the environment, standard input with `--key-stdin`, or a hidden prompt, never an argument: `--key` and `--api-key` are refused) written as one line into `.env.local` where there is one, else `.env` (an empty `NAME=` line is filled in place, a line holding another value is never overwritten, and a file git tracks or doesn't ignore is refused), a model for each role from the package's proposals, an offer of a monthly site budget (none by default), then Test my key. Running it again asks only what is still open. With no terminal, `--non-interactive`, `--json` or a coding agent it asks nothing, and each answer needs its flag (`--provider`, `--yes`, `--role`, `--budget`, `--no-budget`, `--no-test`); `--dry-run` writes no file, installs nothing, saves nothing and runs no test. With `--site <name>` it changes only a live site's stored AI settings (roles, the site budget, and a saved key where the config allows one) through the site's command door, and says that adding the package and setting environment keys are done in code and in the host.

`nextly ai status` shows whether AI is configured, each provider and where its key comes from, each role's model and where it was set, the budgets and this month's estimated spend, and the AI tasks you may run, as text or `--json`, calling no provider and spending nothing. It ends 0 whenever it could read the state, AI not set up or turned off included; `--site <name>` reads a live site's settings through its command door. Neither command prints a key, nor any part of one. Each new refusal has its error code and docs page.

`@nextlyhq/plugin-ai` adds its AI settings' operations under core's `ai` noun, which `nextly ai setup` and `nextly ai status` run on this machine and through a live site's command door (not commands of their own yet), each needing "Manage AI settings" and never offered to chat apps: `ai.settings` (the summary), `ai.roles.set`, `ai.roles.clear`, `ai.budgets.set`, `ai.keys.save` and `ai.keys.remove`. Core keeps the `ai` command noun as part of its AI contract, and the package that provides the AI capability fills it with operations of its own; core's `setup`, `test` and `status` stay core's. Core's AI contract gains a key-free settings summary (`AISettingsSummary`, `AIProvider.settings`), which `nextly.ai.status({ settings: true })` gives a caller who may manage AI's settings. An operation can mark an input field as secret (`secretInputs`): its command makes no flag or `--data` key for it and reads it from standard input or a named variable, the site's command door never holds such a run for approval, and `@nextlyhq/plugin-mcp` serves no tool for it.

The AI contract also names, for any plugin that provides AI, its settings operations' IDs and inputs (`AI_SETTINGS_OPERATIONS`), the variable a saved key is read from (`AI_KEY_INPUT_VARIABLE`), the key variable rule its config checks (`AI_KEY_VARIABLE_PATTERN`), the kinds of provider it offers with the config lines that name each, and, on the status, the permission the settings need; `nextly ai setup` finds the AI plugin through the site's capability registry and adds it by its catalogue name. `nextly commands` marks an operation's secret inputs and shows them read from standard input, and a dry run reads and sends no secret.
