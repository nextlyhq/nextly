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

A command run on a live site that waits for a person's approval now says what it asks and helps you answer it. It prints the request's one-line summary ("Publish 3 posts, delete 1 post"), the approval page's link and the request's ID, and the held answer's `approval` carries the `summary` too.

- **In your own terminal**, it also draws the link as a QR code, to open the page on your phone, opens the page in your browser, and waits. Once the request is decided it ends as the request did: 0 when it ran, 1 when its run failed, 2 when it never ran (refused, withdrawn, expired, or out of date). Ctrl-C stops the waiting, never the request, and ends with 5.
- **Elsewhere** (output that isn't a terminal, `--json` or `NEXTLY_OUTPUT=json`, `--no-wait`, CI, an agent pass, or a coding agent's run, even in a terminal), it prints the summary and the link and ends at once with 5, as before.

`--no-wait` now works on every command whose run can be held, not only on long runs.

Only a link on the site's own origin is opened or drawn. Nothing a terminal sends can approve the request: the approval page stays the only place a yes is given.
