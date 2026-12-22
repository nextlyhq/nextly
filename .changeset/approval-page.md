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

An approval request now has its page in the admin, at the link a held run prints. The person it was made for sees which site it would run on, who asks and what, who it is for, whether it can be undone and its full list, then answers Don't allow or Approve. The page then says how the request stands: running, done, not allowed, stopped part-way with which parts ran, taken back, ended or out of date. A request decided already shows as it stands, with one line when a tap didn't count. An approval that can't be taken now, because the person's permission was removed or AI access is Off or turned off where the site is deployed, says why and leaves Don't allow. The page is drawn on its own, outside the admin's sidebars, so it reads well on a phone.
