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

A command built from the operation list now runs on a saved site, through its command door, when it names the site with `--site <name>`, or when `NEXTLY_SITE` is set in the process environment (@experimental). `NEXTLY_SITE` in an environment file is never read. Without either, every command works on the local project, as before.

- Before anything is sent, the command line reads the site's discovery document. It checks that the site's door offers the command; one it doesn't is refused with "needs Nextly <version> or later on <site>". It finds your sign-in to the site, renewed when due; without one it stops and names `nextly login <name>`. It then prints `● LIVE <site> · as <person>` on standard error, or `· <agent>, for <person>` with an agent pass, so `--json` stays one document.
- While the site's AI access is Off, it says "AI access is off on <site>: an owner turns it on in Settings › AI › Access", and never falls back to a database, even with `DATABASE_URL` set.
- Every call names the protocol version, and no token is printed. Text the site sends is printed with its control characters made spaces.
- `nextly whoami --site <name>` names who you are signed in to the site as. `nextly login` and `nextly logout` take a saved site's name as well as its address.

The command door answers `GET /api/command/caller` with who a token acts for: the person, the kind of credential, and an agent pass's agent (@experimental).
