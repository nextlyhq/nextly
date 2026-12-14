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

A page can now choose its header and its footer separately. Each page has a Header field and a Footer field, each naming a component or None, and a page that leaves a part empty uses the site's default for that part. The page builder's settings hold the site's default header and default footer the same way. A page that names a component which is not published yet falls back to the site's default until the component is published, and the binding report and "shown on" counts follow the same rule.

Pages and sites that still use a layout keep drawing exactly as before: a part with no choice of its own is taken from the page's layout, or from the site's default layout. New exports: `resolvePagePart`, `resolvePageParts`, `pagePartChoices`, `sitePartDefaults` and `PAGE_PARTS` with their types from `@nextlyhq/blocks-engine`, and `effectivePartsFor` from `@nextlyhq/plugin-page-builder`. A layouts provider for the page route may add an optional `readPartDefaults`.
