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

`ctx.auth.aiAppPasses.registerAudience` (experimental) now takes the door's path from the site's root, such as `/admin/api/mcp`, and answers the audience core makes of it: the site's configured `NEXT_PUBLIC_APP_URL` joined to the path, in canonical form. A plugin uses that one string for its protected-resource metadata, `beginConsent`'s `audience` and its challenge, so they can't drift. A plugin can't know the address the site is served on, and a request's own Host is never taken as it. A path that is not canonical is refused: it needs a leading slash, and no trailing slash, query, fragment, percent-encoding, or empty, `.` or `..` segment. On a site with no `NEXT_PUBLIC_APP_URL`, nothing is registered and the answer is null: the door takes no AI-app pass, and the site still starts. Every pass is for the audience it was consented for, so changing the site's address ends the AI-app connections made under the old one: their apps sign in again.
