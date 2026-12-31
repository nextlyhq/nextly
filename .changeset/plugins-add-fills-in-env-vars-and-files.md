---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
---

`nextly plugins add` now adds a plugin's env vars and the project files it needs for you, and never overwrites yours (experimental).

- **Env vars, added without overwriting.** Each env var a plugin reads that has no value yet goes into your local env file (`.env.local` if you have one, otherwise `.env`) and into `.env.example`, with its description in a comment and no value, for you to fill in. A variable any env file gives a value, in any mode (`.env`, `.env.local`, `.env.production`, `.env.development.local` and the rest), is kept exactly as it is and not added anywhere, so an empty line can't shadow it, and no existing line changes. Values are only read to tell whether a variable has one, and are never printed.
- **Secrets are never written.** A secret goes in by name only, with a comment saying to set it in your host's environment settings for a deploy. A plugin declaration that marks an install option `secret: true` is refused (`PLUGIN_DECLARATION_MALFORMED`), since options are written into the committed `nextly.config.ts`.
- **Project files, copied from the plugin's package.** Each file a plugin declares (a route, a proxy) is copied to the path it names in your project and listed in the plan. A file already at that path is yours: it is left as it is, the plan says what to add to it by hand, and the rest is added.
- **`next.config`, wrapped only where it's safe.** A plugin's `next.config` wrapper is added when the file exports a name, an object or a call, in whichever `next.config` file your project has; otherwise the plan prints the lines to add.
- **Your conflicting files are named, never deleted.** A file of yours that stops a plugin working (your own `app/sitemap.ts` beside the SEO plugin) is named, with the reason, in the plan and in the health check.
- **Nothing outside your project.** A path that leads out of the project, through `..`, an absolute path or a link, or into `.git` or `node_modules`, as named or through a link, is never written, and neither is an env file or a record that links out of the project.
- **A record of what was added.** Each file added is recorded with a hash of its content in `nextly.plugins.json`, beside `nextly.config.ts`, so removing the plugin later can tell whether a file is unchanged. Commit it with the change.
- **All of it is undone on a failure.** The env files, the added files, `next.config` and the record are in the copy the command takes first, so a later failure or a stop puts them back. The plan's `byNextly` now says `env` and `files` are done by Nextly, and the apply reports two new steps, `env` and `files`.
