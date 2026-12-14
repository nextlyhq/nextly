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

More of the page builder's messages, labels and docs use the editor's plain words. Visible text only: stored keys, API paths and code names are unchanged.

- Messages about a setting read from a content field say "connect" and "disconnect", not "bind" and "unbind": the page checks ("Connected heading", "connect Alt text to a field"), the disconnect notes, the save and import refusals and the request errors.
- A component's per-copy settings are "properties" in every message, the variants panel and the admin: "Add a property first", "Give the property a name", "Retired component properties".
- Variables messages say "variable", not "token": naming a variable in Design, and importing or exporting a variables file. The stored site style's labels read "Variables" and "Screen sizes".
- A core block's `rel` field is labelled "Tell search engines".
- "Pages that added it earlier", "Give this screen size a largest width.", "Preview screen size" and "Labels and colors".
- The Page Builder docs say Text, Default text, Right panel, Connected fields to fix and Import or Export variables.
