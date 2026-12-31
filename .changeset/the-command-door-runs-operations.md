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

The command door, `POST /api/command`, now runs operations (@experimental). A call's body names one, its input, and whether only its plan is asked for: `{ "operation": "<id>", "input": { ... }, "dryRun": false }`. It runs through the same path the command line uses on your own machine, and is answered with how it ended: `{ message, operation, status, exitCode, result, plan }` for a run or a dry run, and the error it ended with otherwise.

- Only operations that declare the `site` door run there. Any other ID, an unknown one included, gets the same 404.
- A CLI sign-in runs as its person, within their permissions. An API key now works at the door too, held to its own grants, never its maker's, as on the REST API. Neither is capped by the AI access level.
- An agent pass runs as its person, and the site's AI access level caps it: Read only lets it read, Drafts lets it save drafts too, Full lets it make changes. The level is the run's own, so a draft its input raises to a change counts as a change. A run above the level is refused with 403 `AI_ACCESS_LEVEL_EXCEEDED`, naming the level and the run's level. The level is read on every call, so a change in Settings applies to the next one.
- A critical run is refused for every caller with `APPROVALS_NOT_AVAILABLE` until the door can ask for a person's approval.
- A permission the caller lacks is refused by the same check every door uses, naming it.
- Every call that reaches an operation writes one Activity log row, reads and refusals included: the operation, the door, the credential's kind and id, the agent's name for an agent pass, the person, and how it ended. No token and no input value is ever written. A dry run changes nothing and writes no row.
