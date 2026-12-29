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

AI apps (experimental): a site decides who may connect them. By default that is people with a built-in role, a plugin's role based on a built-in one included, and super admins. A role the site made itself doesn't count, and neither does an account with no role. Core reads it live each time an AI-app pass is begun, issued, accepted or renewed. A person who may not is refused with the reason `person-not-allowed`, given only for a code or token that is good: nothing is spent or ended, and the same one works once they may again. The command line's own sign-ins and agent passes answer as before.

A plugin that has `ctx.auth.aiAppPasses` asks `mayConnect(request)` whether the person signed in on a request may connect AI apps, so its consent page can say so first.
