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

A plugin can email the site's owners about an event it declares, through core. A plugin lists each email in `contributes.superAdminEmails` with `defineSuperAdminEmail` from `@nextlyhq/plugin-sdk` (its event, what happened, why owners must know, and up to 3 a day), and sends it with `ctx.notify.superAdmins`, which exists only for a plugin that declares one. Core sends it only in production and never while the site is held; only to active super admins, never handing the plugin an address; at most the declared number per event and 5 per plugin in 24 hours, with a repeated dedupe key skipped; as plain text prefixed with the plugin's label and closed by a footer naming the package; with no link but core's own link into the admin; and with one Activity log row per email that only owners can read. It never throws: every outcome is a result. Owners can list each plugin's emails and turn one off through `/api/plugin-super-admin-emails`, and `nextly plugins add` lists the emails a package declares under `access.superAdminEmails`. Core's own email to owners when AI access changes now reads the owners the same way. Experimental.
