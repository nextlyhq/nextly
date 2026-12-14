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

Every site now knows whether it is in `local`, `staging` or `production` (experimental). The environment is decided once at start-up: from `NEXTLY_ENV`, else from Vercel's own signal (`VERCEL_ENV`: a preview is `staging`), else from where the database is: on this machine, `local` under `next dev` and `production` under `next start`; anywhere else, `production`. The start-up log names the environment and where it came from.

The first start, or a deploy's first `nextly migrate` when the deploy names the environment, stamps the database with its environment, the site ID, the time, the host's project ID and a fingerprint of the media storage location. The stamp travels with the database and is never relabeled. A start whose environment differs from it (a Vercel preview pointed at production's database, say), one under another Vercel project, or one whose `NEXTLY_ENV` isn't an environment (`preview` included) starts held and says so in the log. An existing site is stamped by its first start on this release and isn't held. A single server's site beside its own database is `production` under `next start`, so it keeps sending email.

Plugins read the environment and whether the site is held through `ctx.site.read()`; the SDK adds the `PluginSiteView`, `PluginSiteReading` and `SiteEnvironment` types. Nothing yet acts on the environment or on held mode: email, webhooks and search behave as before.
