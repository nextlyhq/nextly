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

The site's command door and the command line on your own machine now ask the approval policy before a run goes ahead.

- **On the live site**, a critical run started by an agent pass or by your own command-line sign-in, at any AI access level, waits for the approval page. The page can't hold a run yet, so the run is refused under `APPROVALS_NOT_AVAILABLE`, and the message names the page and the kind of run. Before, every caller's critical run was refused the same way, on any site.
- **On a staging or preview site**, a critical run goes ahead within the caller's permissions, and an agent's within the AI access level. An agent pass at Full runs every level there.
- **An ordinary API key** runs a critical run within its own grants.
- **A safety copy first:** through the command door on a staging or live site, a run whose plan counts more than 25 items, or that removes data for good, is refused with `SAFETY_COPY_NOT_AVAILABLE` (409) until safety copies exist. An operation's plan can now say both: an optional `summary` (`action`, `count`, `unit`, `detail`) and `removesForGood`. A run that removes data and doesn't say counts as for good. A delete into the trash says `false`.
- **The site's environment** is read for each call. One that can't be read counts as production.
- **On your own machine** every run still goes ahead without asking.
- **New codes**, each with a page under the CLI error codes and a row in the REST API's: `RUN_REFUSED_AI_ACCESS_OFF`, `SAFETY_COPY_NOT_AVAILABLE`, `CALLER_NOT_ON_DOOR`, `NOT_A_LOCAL_DATABASE` and `UNKNOWN_CALLER`. On a saved site, each ends the command with exit code 2.
