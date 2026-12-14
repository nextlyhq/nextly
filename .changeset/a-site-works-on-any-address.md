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

A Nextly site works on whatever address and port it is served on. Production starts without `NEXT_PUBLIC_APP_URL`, and nothing guesses `http://localhost:3000` any more. With the setting unset, a link that leaves the browser (a password reset, an email verification, an invite, a preview link) uses the address the request came in on, but only when your site has said it is its own: an origin listed in `NEXTLY_ALLOWED_ORIGINS`, one of Vercel's own addresses, or `localhost`, `127.0.0.1` and `[::1]` under `next dev`. `X-Forwarded-Host` and `X-Forwarded-Proto` count only where `security.trustProxy` is on. Any other address, a forged `Host` included, gets no link: the send is refused with the exact setting to add, for example `NEXT_PUBLIC_APP_URL=http://localhost:3006`, and a password reset or a verification resend answers the same whether or not the account exists. An invite that cannot have a link is refused before the account is written. With the setting set, everything works as before.

The MCP endpoint, with no `allowedHosts` and no app URL, answers on the hostnames in `NEXTLY_ALLOWED_ORIGINS` and Vercel's addresses before falling back to `localhost`. Page Builder judges page code on a write from the site's own origin as core knows it for the request (the app URL, else the request's known address), else by relative URLs only: a script from `http://localhost`, or from a forged `Host`, is never counted as the site's own. Plugins can ask the same with the SDK's new `currentSiteOrigin()` (experimental).

`nextly users create-admin` with no address set prints the first administrator's link as a path to open on the site, rather than on `http://localhost:3000`, and setup's administrator with no password no longer needs an invite address. The admin's API address on the server is its path, not a guessed host.
