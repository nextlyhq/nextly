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

A new site starts with a small spacing scale and four corner sizes. On a site whose database held no account and no page when it first started, Design › Spacing lists eight spacing steps under "Spacing steps" (2XS 4px, XS 8px, S 12px, M 16px, L 24px, XL 32px, 2XL 48px, 3XL 64px) and four radius values (Small 4px, Medium 8px, Large 16px, and Round, which reads "pill"). They are the site's own variables, so an author can rename, change, reorder or remove each one, and no core block reads them. Existing sites get nothing written when they upgrade. While a site's Radius group is empty, it offers "Add the starter spacing and radius", which adds the twelve in one change that one Undo takes back, skipping any name the site already uses. An import that brings its own spacing or radius offers, unticked, to remove the starter values while they're unchanged and unused. The built-in "Space 4" is still written on every page, so pages that use it look the same, but Design lists it only while something uses it.
