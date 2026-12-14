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
"@nextlyhq/plugin-ai": patch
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

`nextly login <site>` (experimental) signs the command line in to a live site: you approve it in the site's admin in your browser, or by phone with a short code (`--device`), and it never takes a password or a token. `nextly logout <site>` revokes the sign-in on the site and removes it from this machine. Sign-ins are kept in the system keychain, or in a private file in your Nextly settings folder where there is none. A site can turn phone sign-in off with `agents: { phoneSignIn: false }`. A site on this machine may be signed in to over http (`localhost`, `127.0.0.1` or `[::1]`) for local testing; every other site stays https only. A finished sign-in runs the plugins' `afterLogin` hooks, to notify only, and shows in the Activity log as "Command line, browser" or "Command line, phone code". The approval page reads the approximate place from Vercel's location headers on Vercel, and from Cloudflare's only where `security.behindCloudflare` (experimental) is set; anywhere else the place is unknown. In the admin, a person whose session has ended is now returned, after signing in, to the page they opened rather than to the dashboard.
