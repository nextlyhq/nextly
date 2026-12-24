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

A plan of several changes on a live site asks for one approval. `nextly plan run <file|->` (experimental) sends the commands listed in a JSON file, each `{ "command": "posts publish", "data": { ... } }`, to a saved site in one call, so an agent asks a person once rather than once per change. Where any change needs approval, the whole plan waits as one approval request, with one summary ("Publish 3 posts, delete 1 post") and one link; otherwise every change runs now, in order, stopping at the first that fails (a plan that runs now holds at most 5 changes; a longer one needing no approval is refused, and a held one of up to 20 runs in the background once approved). `--dry-run` shows each plan, the combined summary and whether it would run, wait or be refused. The site's command door takes the plan as `{ "plan": [{ "operation", "input" }, ...] }` beside the single form: 2 to 20 operations, each judged by the same approval rules as on its own (the strictest answer wins), each counted as a call against the caller's limits, and an error about one carrying its place in `data.planItems`. The discovery document states the limit as `limits.planOperations`. A held run's Activity row now names the approval request it waits in, and the approval page says why a request of several steps stopped part-way.
