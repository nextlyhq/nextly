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

The New page dialog asks only for the page's title. Under it, a hint shows the page URL made from the title ("Page URL: /black-friday · change it any time in Page settings"), and **Create page** makes the page (a draft, where the collection has drafts) and opens it in the builder. The dialog no longer asks for the address, the header and footer, or a starter page ("Start from"), and no longer offers "Type": the address is changed later in Page settings, a new page shows the site's header and footer, and it opens empty. A missing title is now said on the Title field when **Create page** is pressed, rather than under a disabled button.

**Compatibility:** `pageBuilder({ builtInStarterPages })` now defaults to `false` (@experimental). The page builder's own five starter pages (Landing, About, Contact, Pricing and Coming soon) are offered only on a site that sets `builtInStarterPages: true`; starter pages a site or plugin registers are still offered on an empty page, and an empty page that is offered none no longer shows "Or start from a ready-made page". A site that wants the five back sets `builtInStarterPages: true`; pages already made from one keep their blocks.
