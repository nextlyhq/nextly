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

The pages an email link opens, such as a password reset or an invitation, now work before their JavaScript has loaded, and without JavaScript. Pressing the button there failed with a server error, because the accounts plugin told the browser to send no referrer, and a browser then leaves out where the form came from, which Next.js requires. `linkPageMetadata` and `linkPageHeaders` from `@nextlyhq/plugin-accounts/next` now send `strict-origin`, which tells others the site's address, never the page's own with the link's token.

A site that uses both has nothing to change. Set the header with `linkPageHeaders` in `next.config`: the tag from `linkPageMetadata` alone makes the form work, but the page's first loads can still carry its full address, token included, to the site's own server. A site that set `no-referrer` on such a page by hand, or wrote that value into a type, should use `strict-origin` instead.
