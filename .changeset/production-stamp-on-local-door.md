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

A `nextly` command run on your own machine no longer trusts the database's address alone to decide it may run everything without asking. An address can look local and still reach production: an SSH tunnel, a cloud SQL proxy or a forwarded port all answer at `127.0.0.1`. The command now also reads the environment stamp the database itself carries, which a site's first `next start` or a deploy's first `nextly migrate` writes.

If your database is stamped `production`:

- a critical run, or one that removes data for good, is refused with `PRODUCTION_DATABASE_REFUSED` (exit code 2), naming the stamp, and nothing changes. A run that removes data counts as for good unless its plan says otherwise.
- reads and ordinary writes still run.
- a command that may be refused this way starts the site without its own start-up writes (no schema sync from your local configuration, no workflow follow-up), so a refusal leaves the database exactly as it was.
- to run it anyway, add `--production-database` to that one command. It is a flag only, never read from a file or a setting, and only commands that can be refused this way take it. It acts only on a database reached on your machine: given with `--site`, it is refused with `INPUT_REFUSED` (exit code 2) and nothing is sent.

If the stamp can't be read (its read fails, or it was written in a form this release can't read), the database may be production's, so the same runs are refused, saying the stamp couldn't be read, with the same `--production-database` to go ahead. A database with no stamp (no table for it, or none in it), or one stamped `local` or `staging`, runs everything as before. See the environments docs for how a database gets its stamp.
