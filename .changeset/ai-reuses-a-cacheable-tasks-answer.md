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
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-ai": patch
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

`@nextlyhq/plugin-ai` now reuses an AI task's answer when the same person runs a task that declares `cacheable: true` on the same request again. The model isn't called, and the run's usage row has the result `cached` at no cost, so no budget is charged. An answer is reused only when the task (its owner and name), its version, the role and its model, the whole instruction part and the whole data part of the request, as the person can read it and after the never-send rules, are all the same. A run can ask for a new result with `fresh: true`, which `nextly.ai.run` and `nextly.ai.stream` now accept and pass to the AI provider. Kept answers are removed 90 days after they were last used, and people who may manage the AI settings can clear one task's answers or the whole site's with `POST /cache/clear`. Kept answers go into the site's own backups and never into an export to another site.
