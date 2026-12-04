---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
---

Every reusable thing now says whether it is linked or a copy, with an icon and a word. Components, the header & footer and collection templates read "Linked": change one and every page that uses it changes. Saved sections read "Copy": adding one adds a copy that belongs to the page. The marks show on the Add panel's tiles, group headings and hover cards, in the Components panel, beside "Save as section…" and "Turn into component…" in the block menus, on the Pages panel's header & footer and collection template rows, and in a new "Reuse" column on the admin's Components, Header & footer, Collection templates and Saved sections lists. The Page Builder overview groups its libraries under "Linked" and "Copies", with one line explaining each group. Saving a section now says "Saved a copy as “Pricing cards”. Adding it to a page adds a copy." Turning blocks into a component says "Turned “Pricing table” into a component. It stays linked: edit it once and every page updates." A component's hover card and Components panel row also show how many properties it has.
