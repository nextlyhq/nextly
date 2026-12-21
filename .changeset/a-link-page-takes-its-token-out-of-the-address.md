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

A page an email link opens, such as a password reset or an invitation, no longer keeps the link's token in its address on a site whose `proxy.ts` hands requests to Nextly. As the visitor arrives, the accounts plugin sends them on to the same page without the token, keeps it for 10 minutes in an HTTP-only cookie of that page's own, and gives the page its `Referrer-Policy: strict-origin`. The page, its scripts and everything it loads then never hold the token; the one request that opens the link still carries it, so the site's own server sees it once, in that request and its access log. A confirmation that went through clears the cookie.

Read the token in such a page with `linkPageToken(options, page, await searchParams)` from `@nextlyhq/plugin-accounts/next` and send it in the form's hidden `token` field: it is empty while the cookie holds the token, and the plugin's action reads the cookie. Where it is `null`, the browser kept no cookie: show its `message` in place of the form. A site without the Proxy keeps the token in the address as before; `linkPageToken` reads it from there, and `linkPageHeaders` still keeps it out of what the page loads.
