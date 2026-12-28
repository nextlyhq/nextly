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

AI apps (experimental): the site's AI access setting holds for AI-app passes. While it is Off, or can't be read, core begins, issues, accepts and renews no pass. `beginConsent`, `issue`, `check` and `rotate` answer a reason of its own, `ai-access-off`, given only for a code or token that is good. Nothing is spent or ended by that: the same code or token works once AI access is back on, so a door answers it as "try again later" (503) rather than as an invalid token. `end` and `revoke` work at every level. The command line's own sign-ins and agent passes answer as before.

A plugin that has `ctx.auth.aiAppPasses` can read the setting with `ctx.auth.aiAccess()`, which answers the level in force and whether agents are paused.

What to do: to let AI apps connect, a person who manages AI access raises the level in Settings › AI › Access; it is Off until then.
