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
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/builder": patch
"@nextlyhq/module-specifiers": patch
---

New: `nextly plugins update <name>` (or `--all`) moves a plugin you've added to a newer version, with the same plan and the same way back as `nextly plugins add`. It picks the newest version that fits your site, or the one you name. The plan shows what changes: the version, config, new env vars and files, new tables with their migrations, commands, and any access you haven't approved before. New access is asked about again at a terminal; `--yes` doesn't approve it, and without a terminal the update is refused with nothing changed (`PLUGIN_UPDATE_NEW_ACCESS`). The update is applied as one step: if any step fails, every project file is put back and your site keeps the version it had. Official plugins move only with Nextly: `nextly plugins update seo` changes nothing and points you to `nextly upgrade`. A Labs plugin that has graduated moves to its Official package in the same plan, keeping its data. Like `add`, `update --site` is refused: plugins change in code, then are committed and deployed.
