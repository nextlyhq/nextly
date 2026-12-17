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

An experimental approval policy, the one rule that will decide whether a run on a site goes ahead, waits for a person's approval on the approval page, or is refused. Nothing uses it yet: the command door and the command line keep their current rules until they are moved onto it.

- On your own machine, everything runs without asking.
- On a staging or preview site, nothing uses the approval page.
- On the live site, a critical run (publishing, things that can't be undone, people, roles and keys, data leaving the site, security) waits for the page when an agent, an AI app or any command-line sign-in starts it. An ordinary API key keeps its own grants. The admin keeps its own confirmation and never asks this policy.
- With AI access Off, or the AI lock on, the site's command door and the AI apps' door refuse every caller, ordinary API keys and command-line sign-ins included. The command line on your own machine is not affected. Above Off, the level caps agents and AI apps only; AI apps go no higher than Drafts.
- Through those doors, on a site that isn't on your machine, a change to more than 25 items, or one that removes data for good, needs a safety copy first; until safety copies exist, such a run is refused before anything changes. A run that removes data without saying whether it's for good counts as for good; a delete into the trash doesn't.
- Each refusal is one of Nextly's error codes: `RUN_REFUSED_AI_ACCESS_OFF`, `AI_ACCESS_LEVEL_EXCEEDED`, `SAFETY_COPY_NOT_AVAILABLE`, `NOT_A_LOCAL_DATABASE`, `CALLER_NOT_ON_DOOR` and `UNKNOWN_CALLER`.
- An environment that can't be read counts as production.
