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

A form placed on a page now uploads each file as it is picked, where JavaScript runs. Each file shows its progress and can be removed, or tried again after a failed connection, before the form is sent. A send made while a file still uploads waits for it, and its button says so. The form then sends the uploaded files instead of their bytes. A file the site refuses (its type, its size, or a site that cannot keep visitors' files) shows the reason beside it, and the form is not sent until the visitor removes it.

Without JavaScript, or where the forms plugin's page script cannot load, a page's form sends its files in the plain form post exactly as before. A site that cannot keep visitors' files private draws the plain file field, and its post gives the same refusal as before.
