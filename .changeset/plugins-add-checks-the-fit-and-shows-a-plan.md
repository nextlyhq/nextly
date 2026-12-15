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

`nextly plugins add` checks that a plugin fits your site before it installs anything, and shows one plan first (experimental).

- **The fit check.** The command reads the `package.json` of the version it would install from the package registry, without installing it, and checks it against your site: the Nextly versions it works with, your database, the plugins it requires and the ones it can't run beside. A plugin that doesn't fit is refused with every reason named (`PLUGIN_DOES_NOT_FIT`), and when an earlier version fits, the refusal names it and the command that adds it. A package that doesn't say it is a Nextly plugin (the `nextly-plugin` keyword or a `nextly` peer dependency) is refused (`PLUGIN_NOT_A_NEXTLY_PLUGIN`). Refused, nothing changes: `package.json`, the lockfile and `node_modules` stay as they were. A folder is read where it is, and `--skip-install` reads the installed package, before any project file changes. A configuration that doesn't load is refused before anything is installed, in the loader's words.
- **Short names.** `nextly plugins add seo` reads `seo` only from the list of Nextly's own plugins that ships with each release, never from npm. An unknown short name is refused with the closest one ("Did you mean seo?") or a pointer to `nextly plugins search`; a name that can't be read, such as an `npm:` alias, is refused too. If the registry can't be reached, a plugin named by its short name is checked against the declaration this release ships for it.
- **The plan.** Before it changes anything, the command shows one plan: the tier (Official, Labs · Experimental, or Community · not reviewed by Nextly, with a community package's publisher, weekly downloads and first publish, and a note when its name looks like one of Nextly's), the fit, every package with its exact version, the change to `nextly.config.ts` as a diff, env vars to fill in, files, tables and collections with their migrations, the install step, commands and agent tools, what it may access, and the build step. The package is then installed at the exact version the plan shows. The env vars, the project files and the backup before migrations are marked as your own steps for now ("add it yourself for now", "back up your database first"), and the JSON document's `byNextly` says the same: false for each until the command does it.
- **`--plan`.** `nextly plugins add <name> --plan` prints the plan and changes nothing; `--dry-run` shows the same plan. `--plan --json` writes the plan as one document (`nextly.plugins.add/1`); `--json` without `--plan` or `--dry-run` is refused (`PLUGIN_ADD_JSON_NEEDS_PLAN`).
- **Added in code.** `nextly plugins add --site <name>` is refused (`PLUGIN_ADD_ON_SITE`): add the plugin on your machine, commit, and deploy.
- **Exit codes.** A refused name, package, fit or `--site` ends with exit code 2 (a package the registry doesn't have is `PLUGIN_NOT_ON_REGISTRY`); a registry that can't be reached ends with 1 (`PLUGIN_REGISTRY_UNREACHABLE`).
- **Already added.** A plugin already in your configuration is not installed again; the plan says so, and names a newer version that fits when there is one.
