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

Headers and footers live in Components. The Page Builder's Components list has tabs above it, All, Headers, Footers and Other, each with its count, filtering the list by a component's "Use as": Headers and Footers list the components used as one, and Other every component used anywhere. The site's default header and footer are marked "Site default" beside their names in that list (for whoever may manage the site's settings, who can read which ones they are). A component's "Use as" now offers "Anywhere" as a choice beside Header and Footer, so a component set to Header can be set back; the stored values are unchanged (`header`, `footer`, empty for Anywhere).

The separate Header & footer list is gone from the Page Builder menu and its overview, and the builder's Pages panel no longer has a Header & footer group (nor, on a site that draws its header and footer in code, the line about it). The notice after a first header is published says "Change in Settings" and opens the Page Builder's Settings, where the site's header and footer are chosen; on a Single, the selected header's card and Delete send the author to Settings too. The import bar no longer names a header & footer list.

In the admin, an entry list that a link moves to another `?where=` filter goes back to its first page, as it already did for a filter chosen in its toolbar.
