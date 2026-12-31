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

A new project gets the features you tick at install. Page Builder, SEO and Forms, from the questions or `--features`, were read and shown, then never added: the project had none of their packages and none in `nextly.config.ts`. Each is now added once the project is installed, by the project's own `nextly plugins add`, so a project made with a feature and one that adds it later end up the same. A failure stops the run with exit code 1, keeps the folder, and names the command that adds the feature again. Each runs with the project's own `.env`, so a `DATABASE_URL` left in your shell never sends a plugin's tables to another database. With `--skip-install`, on PostgreSQL or MySQL with no connection string given, or with Yarn's Plug'n'Play installs, the next steps print that command for each feature instead.

`nextly plugins add` now installs with Bun in a Bun project (`bun.lock` or `bun.lockb`), as it already did with pnpm and Yarn, instead of with npm beside Bun's lockfile. Languages chosen at install are named in the next steps with where to add them, Settings › Languages, since the installer doesn't set them up yet.
