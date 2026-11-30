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
---

A header & footer is never called a "set", "areas", "layouts" or "Main" where an author reads it. The site's own is "Site default" wherever it is picked or listed, and another one is "Header & footer: Landing": the page's Header & footer menu, the Pages panel, menus, dialogs, toasts and errors say so, and the default's delete is refused with "This is the site default. Make another header & footer the default before deleting it." A header & footer's admin form shows a Header picker and a Footer picker in place of the Areas list, writing the same stored rows. Saved section sizes read "One block", "A few blocks" and "A full-width band" in the save dialog and the admin form, where a row already stored as a page keeps its size, shown as "A whole page"; the band's hint no longer mentions a footer. The in-place picker's link reads "Browse all blocks and saved sections →", the Add panel's saved sections list is named "Add a saved section", and a component's per-copy settings are its properties ("Feature card · 2 properties", "Make this a property of the component"). Upgrading changes the labels and form controls the page builder's Header & footer and Saved sections collections store, which are settings: run `nextly migrate:create` and `nextly migrate` so the admin's forms show the Header and Footer pickers and the new size names. Nothing else changes: no column, stored field or value, collection slug, API path or error code moves, and no data moves.
