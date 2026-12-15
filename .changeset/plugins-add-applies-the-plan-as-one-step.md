---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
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
---

`nextly plugins add` applies its plan as one step once you approve it, puts every file back if anything fails, and never waits on a hidden question (experimental).

- **One approval.** After the plan, the command asks once, `Apply this plan?`: Yes by default for Nextly's own plugins, No for a Community package, so Enter alone changes nothing. `--yes` applies it without asking. With no terminal, or with `--json`, nothing is asked: without `--yes` the run is refused with exit code 2 and nothing changed (`PLUGIN_ADD_NEEDS_APPROVAL`), naming the command that applies it.
- **One step.** The command takes a copy of every project file the plan may touch, then installs the packages, checks the plugin's declaration against its own definition once installed (each difference named, `PLUGIN_DECLARATION_DISAGREES`), registers it in `nextly.config.ts`, adds the build step, generates types, loads the config with the plugin, applies its schema and install step to the database, and runs a health check. The run is done only when the health check passes.
- **Nothing left half done.** If any step fails, or you stop the run, every project file it changed or added is put back: `package.json`, the lockfile, `nextly.config.ts`, env files, the build script and generated types, and `node_modules` is installed again from the restored lockfile. The result names the step and why (`PLUGIN_ADD_FAILED`, or the step's own error).
- **No hidden questions.** The package manager gets no input and writes to standard error, so a script that asks something reads the end of its input instead of waiting, and `--json` keeps standard output to one document. `--json` now applies the plan too (with `--yes`), and its result is the plan with what was done; `PLUGIN_ADD_JSON_NEEDS_PLAN` is retired.
- **No plugin install scripts.** A plugin whose own package declares a `preinstall`, `install` or `postinstall` script is refused before anything is installed (`PLUGIN_HAS_INSTALL_SCRIPT`). Its dependencies follow your package manager's rules, and the plan names each one with a build script and whether pnpm, Bun, npm or Yarn will run it.
- **The plan names the command that applies it.** Its last lines give `nextly plugins add <package>@<exact version> --yes` (`applyCommand` in the JSON document), so an agent that reads the plan and applies it later installs the version it read; if that version can't be installed, it is refused rather than another installed in its place.
- **The declaration is what a plugin may reach at most.** A plugin whose code reaches less than its declaration grants (a host it calls only once configured, a shorter time limit) is added; one that reaches more is refused. Each difference `comparePluginPackageDeclaration` names now says which way the code differs (`direction`: `more`, `less` or `other`).
- **The result.** When it succeeds, the command prints each step and how it ended, where that differs from the plan, what to do next (env vars to fill in, files to add) and how to remove the plugin again.
