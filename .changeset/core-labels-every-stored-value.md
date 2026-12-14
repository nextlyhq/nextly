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

Core now labels every table, column and stored setting it keeps with one of six labels: content, settings, personal, credential, secret or runtime. A value leaves the site only where its label allows: an export to another site carries content and settings, and personal data only when people are asked for; the site's own backup, which is always encrypted, also carries credentials and secrets, and of the site's working state only the activity and security logs. Text written outside core (a job's input, a plugin's event payload, a webhook receiver's reply, a mail provider's or database driver's error) stays with the site. A webhook's whole configuration, its address included, is treated as a secret. Internal for now: the filter that applies the labels to each row (keeping home, with a warning, a plugin table or column nobody labelled), a scan that finds live payment keys, chat webhook addresses, cloud access keys and database addresses with passwords in content text, and the scan tests use to find a known value in a writer's output, now also inside a longer base64 value. A test fails when a core table or column is added without a label.
