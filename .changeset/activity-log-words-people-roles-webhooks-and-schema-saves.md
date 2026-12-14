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
"@nextlyhq/mcp": patch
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

The Activity log says in plain words what happened for every kind of row the site now records. A person added, invited, changed, switched off or on, or taking up their invitation reads as "Sara Malik invited Omar Haddad" or "Omar Haddad signed up"; a role made, changed, given new permissions or deleted reads as "deleted the role Editor, held by 4 people". Webhook rows say what was done, "changed a webhook: URL, headers", "resent 12 missed events to a webhook", and the site's own switch-off reads "System switched off a webhook after 5 failed deliveries in a row". A Schema Builder save says which kind of type it touched and counts the fields it added, removed and changed. These rows read before as the kind's label alone. Fields are named, never their values.
