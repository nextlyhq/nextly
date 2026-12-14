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

`nextly users create --role admin` now stores the site's "Share anonymous usage data" switch as it makes the first administrator, and prints one line after "Created the first administrator" saying whether the site's usage data is on or off and how to change it. The switch starts off where a person said no: for the installer run that made the project (`--no-telemetry`, which writes its answer into the project's `.env`) or on this machine (its saved "off", `DO_NOT_TRACK` or `NEXTLY_TELEMETRY_DISABLED`); a run that is off only because it is in CI or a deploy build leaves it on. It only sets where the switch starts, never locks it: Settings › General › Usage data changes it. A switch that cannot be stored stops the command before the account is made. Nothing is sent yet.
