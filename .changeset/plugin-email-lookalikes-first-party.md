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

A plugin's email to the site's owners is judged more strictly when it claims to be Nextly.

- A label or subject that spells "Nextly" with look-alike letters is refused for every look-alike Unicode's UTS #39 confusables data names (Unicode 18.0.0), such as Lisu and Coptic letters, and for Latin small capitals ("ɴᴇxᴛʟʏ"). This replaces a short hand-written list. A plain label, including one in another script, is unaffected.
- A plugin named `@nextlyhq/…` speaks as Nextly only when the plugin was defined by the installed `@nextlyhq/` package's own code. A plugin defined in the app's own folder, or by another package, under an installed package's name now gets the neutral label. Where the defining code was bundled by a Next.js build, the installed package alone decides, as before.
