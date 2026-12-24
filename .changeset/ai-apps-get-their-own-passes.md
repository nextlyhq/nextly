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

AI apps get passes of their own from core, through `ctx.auth.aiAppPasses` (experimental), given only to a plugin that declares `capabilities.auth.aiAppPasses` (and `access.aiAppPasses` in its declaration, shown at install) and that the app lists in the new `auth.aiAppPassPlugins` in `nextly.config.ts`, as it lists a login plugin: an enabled plugin that declares it unlisted refuses the boot, naming the line to add, and `nextly plugins add` names that line in its plan. A pass is begun only on the consent page's POST, past the admin's cross-site check, for the person signed in to the admin, who the plugin never names, on a session signed at their current session epoch, so a session ended on another instance founds no pass, and for an audience the plugin registered in `init`; one audience belongs to one plugin, and registering after every `init` has run throws. A plugin exchanges, checks, renews, ends and revokes only passes for the audiences it registered; another plugin's code or token is refused as an unknown one and ends nothing. The one-use code is bound to the app that asked: it is exchanged within 10 minutes only by the same client, naming the same redirect address, with the PKCE (S256) verifier of its challenge, for a 15-minute access token and a refresh token. Each pass is for one audience, carried by its access tokens as their `aud` claim and checked by the door. The refresh token is replaced on every use and only for the same client, ends 30 days after its last use, and the pass ends 90 days after consent. A code or refresh token used twice, or by another client, address or verifier, ends every token of its connection and records why. Ending the connection, deactivating the person, an administrator setting their password, or the person losing a role they held at consent (taken away or lapsed) refuses the next call. A check answers when the access token expires and the pass's client and scope, and `revoke` ends a pass's connection by any of its own tokens, changing nothing for any other value. Only hashes are stored, and the pass is refused at the command line's door, by the admin and by the REST API.

The pass store gains seven nullable columns on PostgreSQL, MySQL and SQLite: `connection_id` (with a unique index, so two consents racing for one connection record one pass and refuse the other), `allowed_by_roles`, `audience`, `client_id`, `redirect_uri`, `code_challenge` and `scope`. On MySQL `connection_id` and `audience` are binary, so they compare exactly, letter case included, as on PostgreSQL and SQLite; both are limited in UTF-8 bytes (64 and 512) on every dialect. An existing database needs `nextly migrate` to add them, on every dialect: the SQLite tables a site creates without migrations are made only when missing, so a table that is already there gains no columns from them. The pass, its door and its token type, which nothing issued before, are now spelled `ai-app-pass`, `ai-app` and `nextly-ai-app+jwt`.
