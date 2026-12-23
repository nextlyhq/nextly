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

An agent can now ask for an API key with `nextly api-keys request` (the `api-keys.request` operation) through a site's command door. The request always waits for the person's approval on the approval page, on staging and preview sites as well as the live one. Approved, the key is made as the person's own, marked as an agent's key, ending in 30 days unless 7 or 90 are asked for, with no more rights than the person has. The page shows the key once, with a copy button and a warning that it won't be shown again; the agent never receives it, and reads only the key's id, prefix, name and who holds it. If the site stops before the key is shown, the page says the key may have been made and to revoke it in API keys. A database `nextly migrate` has not given the agent mark refuses the request, naming the command.

An agent's key never lasts forever, whichever way it is made or edited: `POST /api/api-keys`, `PATCH /api/api-keys/:id` and the admin's forms now refuse a key marked as an agent's that never ends (`expiresIn: "unlimited"`), and ask for 7, 30 or 90 days. Marking a key that never ends as an agent's is refused the same way. An agent's key made before this that never ends keeps working and can still be renamed: find it in **Settings → API keys** (marked "Agent's key", expiring "Never") and either take the mark off or revoke it and make a new one with an end date. An API key can't ask for another key: `nextly api-keys request` made with one, an agent's or not, is refused with `APPROVAL_REQUESTS_NEED_SIGN_IN` before anything is planned.
