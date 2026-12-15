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

The Page Builder's Components, Sections and Collection templates lists now read like the admin's other lists. Components and Collection templates have a "Used on" column ("3 pages", "51 entries") in place of the "Reuse" badge that said the same thing on every row. Sections say under the title that a section is copied into pages, so editing one doesn't change pages that already use it. Components has a "New" menu with New component, New header and New footer; a header or footer opens with its "Use as" already set. The "Site default" mark now shows to everyone who can read components, not only people who can open Settings. The Page Builder's lists, a component's form and its Fonts, Settings and Connected fields pages all start their breadcrumb at "Page Builder".

Across the admin, a list's New button is written in sentence case ("New post"). The Slug column follows a collection's own `defaultColumns`, so a collection that leaves it out has it under Columns. The API button is off until you turn it on under Columns, and each row's ⋯ stays in view at the table's right edge when the table scrolls sideways. A collection listed in a plugin's own menu entry starts its breadcrumb at that entry. Plugins get a new `collection.list.actions` admin place for blocks beside a list's title, which can stand beside the New button or replace it.
