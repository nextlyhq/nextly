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

AI results are kept for a person to review, and AI never publishes. An AI task whose result is a suggestion now keeps it beside one field of one entry, with the proposed value, the field's content hash, the run and what made it (the task and its version, the provider and model, the person it ran for, the agent where one acted). Only a signed-in person accepts a suggestion: the accept is their own save, through their permissions, the field's rules, hooks and versions, one step in the entry's history, with them recorded as its reviewer. A suggestion whose field changed since it was made is outdated, and is accepted only with the hash of the current value the person was shown. API keys and agents may make suggestions and dismiss those made for their person, never accept one. A task whose result is a draft saves it into the field as the run's caller, held as a draft and never published, and is refused on a collection whose saves go live. Each version written from an AI result records what made it. The activity log records each suggestion made, draft written, accepted and dismissed. Dismissed suggestions are removed at once, waiting or outdated ones after 30 days, accepted ones after 13 months, by a nightly job.

A task that declares a result target other than a suggestion, a draft or its caller is refused at start with a message naming the target. A run's target can name a field and one of the site's languages, which its reader reads in; a run whose task writes a draft is handed a draft writer bound to its caller and target; and a run names the API key it came on, for attribution only.
