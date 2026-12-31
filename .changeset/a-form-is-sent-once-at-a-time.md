---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

A Form that posts to its own page is sent once at a time. While a send is on its way, or the page an accepted send leads to is loading, another press of the button sends nothing more, so a slow answer no longer ends in two entries and two sets of emails. A form that comes back refused or failing is sent again by the first press.

The visitor sees that the form is being sent: its button fades in and out, or stays faded where less motion is asked for. The form is marked `aria-busy` and its button `aria-disabled`, so a site can style it and a screen reader can say it, and the button keeps its focus. The Forms plugin's spam check marks the form in the same way while a send waits for the check.

Without JavaScript nothing changes, and neither does a form with a file field, which posts as before.
