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
- On the live site, a critical run (publishing, things that can't be undone, people, roles and keys, data leaving the site, security) waits for the page when an agent, an AI app or any command-line sign-in starts it. A person in the admin and an ordinary API key keep their own permissions and grants.
- With AI access Off, or the AI lock on, agents, AI apps and command-line sign-ins are refused. Above Off, the level caps agents and AI apps only; AI apps go no higher than Drafts.
- A change to more than 25 items, or one that removes data for good, on a site that isn't on your machine needs a safety copy first; until safety copies exist, such a run is refused before anything changes.
- An environment that can't be read counts as production.
