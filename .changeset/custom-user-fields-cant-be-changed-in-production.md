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
"@nextlyhq/storage-uploadthing": patch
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
"@nextlyhq/mcp": patch
---

Custom user fields can no longer be added, changed, reordered or deleted on a live (production) site, as the Schema Builder can't: their definitions change the database's schema, which reaches production only through migrations. The server refuses each change with the Schema Builder's "Builder disabled" answer by every road (the admin's routes, the stand-alone `nextly/api/user-fields` routes, the dispatcher and the Direct API's `userFields`), and runs no schema statement for it. The admin no longer offers the user fields page there: the Users page has no Fields button, and the page's addresses go to the dashboard. Everything else keeps working: every user keeps every custom field and its value, the user forms show and save them, and the definitions can still be read. To add or change a user field for production, define it in code (`users.fields` in your Nextly config) and deploy; `nextly migrate` adds its column. Saving fields made in the admin to code is coming. Where `admin.branding.showBuilder` is `false` in development, the admin's roads are refused the same way, while changes made in code through the Direct API go ahead, as they do for the Schema Builder.
