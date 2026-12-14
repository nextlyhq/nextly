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

Nextly has a command door, `POST /api/command`, where the command line and the agents it signs in will reach a live site (@experimental). It runs no operation yet, so every call that gets through is answered that none runs; what it settles now is who may knock.

- While AI access is Off, or `NEXTLY_AI=off` or the config's `ai: "off"` holds it there, every verb and path under `/api/command` answers 404, as an address nothing serves does.
- It takes a bearer token alone, a CLI sign-in's or an agent pass's. A session cookie is never read, so a signed-in browser reaches nothing by carrying one. A chat-app pass, or any other token, is refused with 401 and `WWW-Authenticate: Bearer`.
- A browser request from another site, an `Origin` that is not the site's own or `Sec-Fetch-Site: cross-site` or `same-site`, is refused with 403. The door sends no CORS headers, whatever `security.cors` allows for the rest of the API. A request with no `Origin`, as the command line sends, is allowed.
- Built-in limits, counted in the limit store the site selected, so on the database store every instance shares them: 300 calls a minute per address before authentication, a growing wait after 10 refused tokens in a row from one address, then 120 calls a minute per credential and 600 per person. A refusal is 429 with `Retry-After`. When the limit store cannot answer, the door refuses with 503 rather than let calls through uncounted.
- Every answer carries `Cache-Control: no-store`.

A plugin can no longer declare a root route under `/command`: the door answers every request there first.
