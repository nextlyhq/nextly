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
"@nextlyhq/mcp": patch
---

Server calls are now checked by default. A Direct API call (`nextly.find`, `getNextly()`, a hook's `req.nextly`) that passes no `overrideAccess`, and a plugin's `ctx.services` call that passes no `as`, are judged by your access rules: as the `user` they name, or as a signed-out visitor when they name nobody, exactly as a REST request with no session is. Before, a Direct API call skipped every rule unless it said `overrideAccess: false`, and a plugin service call naming no `user` ran as the system. Code that must skip the rules asks for it: `overrideAccess: true` on a Direct API call, `as: "system"` on a plugin service call.

`ctx.services.users`, the media reads of stored records (`findById`, `listMedia`, the folder reads, `copyOf`, `copiesOf`, `isInUse`, `readBytes`) and the history reads (`ctx.services.versions.list`, `get`, `getAutosave`, `pendingEditRows`) now take the same options, where some took a request context, and are checked the same way. A plugin call that passed an empty context or none ran as the system and is now a signed-out visitor's: `users.findById(id, {})` is refused, and `users.findById(id, { as: "system" })` runs as before. A call to `ctx.services.users` or a media read that passed a request context naming a `user` also ran as the system, since those services ignored the context; it is now checked as that user, so it needs `read-media`, or `read-users` unless it reads the caller's own account. A person's own account needs only to be named, as on `/api/me`. `authenticate` checks the password only and returns the account record, whoever the call names; a sign-in plugin owns lockout, account state and rate limiting. `ctx.services.email` is unchanged.

The shared instance (`getNextly()`, `nextly`, a hook's `req.nextly`) takes no access default: `requireNextly({ overrideAccess: true })`, `requireNextly({ user })` and `requireNextly({ actor })` throw `INVALID_INPUT`, since each would apply to every call naming nobody, whichever code built the instance first. Name trust or the person on each call, or make an instance of your own with `new Nextly({ overrideAccess: true })` or `new Nextly({ user })`.

This is a breaking change. After upgrading, run `npx nextly codemods run checked-server-calls`. It changes no file: it lists every Direct API and plugin service call that may have relied on the old trusted default, with its file and line and what to do (add `overrideAccess: true`, or `as: "system"` on a plugin service, where the call must keep bypassing access rules), and a person decides each one. It cannot rewrite them safely: the shared instance, an instance of your own and a request's share one type, so no tool can tell a trusted call from one already checked, and wrong trust would widen access. It finds the call forms it names at its end; a call written any other way that relied on the old default is refused when it runs, and the error's message and log message say it now runs as a visitor and name the fix (`overrideAccess: true` or `user`, `as: "system"` on a plugin service), while a visitor's REST answer stays the generic refusal. The `nextly codemods` command is experimental. In plugin tests, `createTestNextly`'s `t.nextly` stays trusted; the code under test is checked. Nextly's own plugins and the blog template now ask for trust where they need it, so nothing a person sees changes. The Page Builder's `loadSiteStyle` reads the stored site style as the server, whatever reader it is handed, because every published page compiles it into public CSS; the Site Style's versions and autosave stay behind its permission. See the upgrade guide, "Server calls are checked by default".
