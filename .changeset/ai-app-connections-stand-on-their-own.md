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

The MCP plugin holds these rules for the connections people make with AI apps (`@experimental`; sign-in isn't served in this version, so nothing changes for a site):

- The same app on two computers keeps two connections. One person can have 10 to one app; picking up an eleventh ends the one longest unused, and the audit log says so.
- A connection that is ended is over at every address of the site that shares its database.
- An app's published details are read for what the site can use: return addresses it can't use are left out, and an app that prefers another way to prove itself connects without a secret where it says it can.
- Adding an app by hand with a return address on your own site is refused, since no app may return there.
- A code or token used twice is recorded once, for the app and the person whose connection it was.
- Where the site can't read what a person may do, they are told to try again, and nothing is connected.

For plugins that issue passes for AI apps (`ctx.auth.aiAppPasses`), a refusal of `issue` or `rotate` names the connection once it is over (`over`), and the tokens say when the pass ends unused (`unusedEndsAt`). `readableContent` answers `complete: false` where the caller's roles or permissions can't be read, and `ctx.caller.can` throws there when it is asked with `{ orThrow: true }`. `ctx.auth.aiAppPasses.mayConnect` throws `SERVICE_UNAVAILABLE` where the site can't read who may connect.
