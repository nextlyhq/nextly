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

`nextly plugins add` records Nextly's own packages at the exact version it installs. It used to record a first-party plugin such as `@nextlyhq/plugin-page-builder` as a caret range, `^0.0.2-alpha.91`, which the stray stable `0.0.2` on npm also satisfies: switching package managers, deleting the lockfile or running `npm update` then installed that old release, and the site refused to start. Each package manager is now told to save the exact version (`--save-exact` for npm and pnpm, `--exact` for Bun and Yarn), as the scaffold and `nextly upgrade` already declare them. Other packages are recorded as before. A project that already has a caret for a Nextly plugin can run `nextly upgrade`, which rewrites it to the exact version.
