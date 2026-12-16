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

A page can now store its header and its footer separately: each part names a component, None, or is left empty to use the site's default for that part, and the page builder's settings store the site's default header and default footer the same way. The page route, the binding report and the "shown on" counts read these choices with one rule. A page that names a component which is not published yet falls back to the site's default until the component is published. A component the site uses as its default header or footer can't be deleted or unpublished while it does; Delete component says so before it turns any page's copies into plain blocks. The new fields are kept out of the admin's forms for now; they can be written through the API, and the editor's controls for them come in a later release.

Pages and sites that still use a layout keep drawing exactly as before: a part with no choice of its own is taken from the page's layout, or from the site's default layout. New exports: `resolvePagePart`, `resolvePageParts`, `pagePartChoices`, `sitePartDefaults`, `partComponentIds` and `PAGE_PARTS` with their types from `@nextlyhq/blocks-engine`, and `effectivePartsFor` from `@nextlyhq/plugin-page-builder`, all marked experimental. A layouts provider for the page route may add an optional `readPartDefaults`, and reads the part fields only when its `pageFields` names them.
