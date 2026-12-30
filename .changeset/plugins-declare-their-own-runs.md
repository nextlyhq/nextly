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

A plugin can declare its own long-running work: `defineRunKind` in `contributes.runKinds`, started, read and steered through `ctx.services.runs` (experimental). Such work is done in steps on the site's jobs runner, keeps its place between passes, can pause or wait, and can run as the person who started it. A plugin sees and steers only its own runs. A run whose starter lost their account, their API key or a permission it needs stops before its next step. A kind can narrow who may cancel or resume its runs with `nextly jobs`, which answers anyone else with `BACKGROUND_RUN_STEER_REFUSED`, and says who may read there what they made. A background run that waits between two passes is cancelled at once, and a long one leaves the site's other scheduled work its share of every pass.
