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

A production start no longer generates, stores or prints the setup token. The token opened first-administrator setup, and printing it put it in the host's logs, where anyone who could read them could open setup with it. While an install has no administrator, each production start now logs one line starting with `[nextly] SETUP TOKEN` that says setup is waiting for a token, names `nextly setup token --reveal` and `NEXTLY_SETUP_TOKEN`, and holds no token.

To get a token, run `nextly setup token --reveal` with the install's own environment, so it reaches the production database, or set `NEXTLY_SETUP_TOKEN` before deploying. A token that an earlier release printed at a start keeps working until it expires, 24 hours after it was made. Automation that read the token from a start's output stops finding one: run the command or set the variable instead, or create the first administrator with `nextly users:create-admin`.

The refusal for a missing, wrong or expired token now reads "A valid setup token is required. Run nextly setup token --reveal against this install's database for one, or set NEXTLY_SETUP_TOKEN.", and `nextly setup token` without `--reveal` now says "Made a new setup token in this install's database; any earlier one no longer works."
