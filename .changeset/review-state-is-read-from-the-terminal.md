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

Review state can be read from the terminal (experimental). `nextly workflows status <id> --collection posts` shows where an entry stands in review, part by part: its stage, who it waits for and the steps you may take; `nextly workflows status --single homepage` does the same for a Single. `nextly workflows get --collection posts` shows the workflow itself, its stages and the steps between them. `nextly workflows waiting list`, or `nextly workflows waiting` for short, lists what waits for you, oldest first, 20 a page and at most 100, with the command for the next page; a word after `nextly workflows waiting` that names none of its commands is refused as an unknown command, with `--help` too. Each runs on this machine or on a saved site with `--site`, as you or as your API key, prints one JSON document with `--json`, and tells only what you may read there: something that doesn't exist and something you may not read are answered alike. None of them changes anything. In code, `nextly.workflows.definitionOf({ collection })` answers a collection's or Single's stages and steps, and a checked `nextly.workflows` call made with an authenticated API key's scope is made as that key: `apiKeyId` is needed only beside a scope built by hand, and one that names another key than the scope's is refused.
