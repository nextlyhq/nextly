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

`nextly plugins add` shows in plain words what a plugin may access, in the plan: the content it reads and writes, the public addresses and admin screens it adds, the hosts it calls, the secrets it keeps, and whether it reaches the database directly or decides who is signed in. For a Labs or Community plugin the question that applies the plan names that access again. Two kinds of access need a line you add to `nextly.config.ts` yourself: reaching the database directly (`db.rawSqlPlugins`) and deciding who is signed in (`auth.loginPlugins`). The command never writes that line, with or without `--yes`: the plan shows it, and the add is refused before anything is installed (`PLUGIN_ADD_NEEDS_CONSENT`) until the line is there. Once installed, a package that declares other access than the plan showed is refused with every file put back (`PLUGIN_ADD_ACCESS_DIFFERS`), and so is one asking for either of those two kinds under a plugin name other than its package's (`PLUGIN_ADD_CONSENT_NAME_DIFFERS`). Each add records in `nextly.plugins.json`, beside the config, the access approved as installed, for which version, by whom and how (answered, or `--yes`), so a reviewer sees it in the change; the record is never a grant.
