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

The accounts plugin can take a link's token out of the address of the page an email link opens, such as a password reset or an invitation, with the new `linkTokens: "cookie"` option. It is off by default (`"address"`), so nothing changes for a site until it asks: its link pages read the token from their address, as the README said, and would find none once it moved.

With the option on, on a site whose `proxy.ts` hands requests to Nextly, the plugin answers a visitor arriving from the link with a redirect to the same page on the site's origin without the token, keeps it for 10 minutes in an HTTP-only cookie of that page's own, and gives the page its `Referrer-Policy: strict-origin`. The page, its scripts and everything it loads then never hold the token; the one request that opens the link still carries it, so the site's own server sees it once, in that request and its access log. The plugin's server actions and REST endpoints read the cookie when the form or body sends no token and no code, and clear it once the confirmation went through.

To turn it on, change each link page to read its token with `linkPageToken(options, page, await searchParams)` from `@nextlyhq/plugin-accounts/next` and send it in the form's hidden `token` field (it works with the option off too), show its `message` in place of the form when it is `null`, and then pass `linkTokens: "cookie"` to `accounts()`.
