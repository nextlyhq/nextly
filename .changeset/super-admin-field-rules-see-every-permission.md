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

A field rule run for a super-admin is handed every permission that exists, whatever rows the super-admin role holds. The role made by code on an empty install (the first account created through `users.create`, as a seed script run before setup does) holds no stored permissions, and a later start adds only permissions that are new, so a rule written as the docs show it, `permissions.includes("update-…")`, hid the field from the site's owner for good: on such a site the owner read a form's notification rules and internal note as empty, and could not see or set who a form tells in the Inbox. Field rules still run for a super-admin, so a field whose rule is `false` stays hidden, and an API key is judged by its own permissions, even one a super-admin made.
