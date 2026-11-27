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
---

Server calls are now checked by default. A Direct API call (`nextly.find`, `getNextly()`, a hook's `req.nextly`) that passes no `overrideAccess`, and a plugin's `ctx.services` call that passes no `as`, are judged by your access rules: as the `user` they name, or as a signed-out visitor when they name nobody, exactly as a REST request with no session is. Before, they skipped every rule unless they said `overrideAccess: false`. Code that must skip the rules asks for it: `overrideAccess: true` on a Direct API call, `as: "system"` on a plugin service call.

This is a breaking change. After upgrading, run `npx nextly codemods run checked-server-calls --dry-run`, then without `--dry-run`, to spell out the trust your code relied on; it lists any call it cannot rewrite safely, for you to change by hand. The `nextly codemods` command is experimental. In plugin tests, `createTestNextly`'s `t.nextly` stays trusted; the code under test is checked. Nextly's own plugins and the blog template now ask for trust where they need it, so nothing a person sees changes. See the upgrade guide, "Server calls are checked by default".
