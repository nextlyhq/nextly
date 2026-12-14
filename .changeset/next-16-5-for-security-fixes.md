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

Nextly now needs Next.js 16.5.1 or later (within 16.x), and new projects start on Next.js 16.5. Next.js publishes the security fixes for Next.js 16 on its newest minor release only: its security release of 2026-12-15 (eight high, one medium and one low severity issues) ships on the 16.5 line, and no 16.4 release will receive it.

What changes for an app on Next.js 16.4: every package that declares a peer on `next` now asks for `^16.5.1`, so installing this release shows a peer warning; Nextly refuses to start, naming the installed Next.js and the supported range, until Next.js is updated; and `create-nextly-app` asks an existing app to update Next.js before it adds Nextly. Update both in one change: `pnpm add next@^16.5.1 sharp@^0.35.6` (or your package manager's equivalent). `nextly`'s optional peer on `sharp` now asks for `^0.35.6`, the version Next.js 16.5 installs.

Also for Next.js 16.5:

- `nextlyHtmlLimitedBots` carries Next.js 16.5's own crawler list, which it extends.
- `nextlyTracingIncludes()`, and `withNextly()`, which adds it to every route, now also ship six Next.js files that files they already shipped require, three of them new in 16.5, so a function whose trace does not follow Nextly's own requires still loads them.
- A new project's `AGENTS.md` already holds the blocks `next dev` writes into it, so the first `next dev` leaves it unchanged. A new plugin's `.gitignore` leaves out the `AGENTS.md` that `next dev` writes into its `dev/` playground.
