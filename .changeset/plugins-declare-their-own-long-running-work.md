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

Plugins can declare their own long-running work (experimental). A plugin lists kinds of run in `contributes.runKinds`, each made with `defineRunKind` from `@nextlyhq/plugin-sdk` and named in its own namespace (`acme-search.reindex`); a start refuses a kind outside that namespace or under a taken name. `ctx.services.runs` starts, reads, lists, cancels and resumes the plugin's own runs, and `driveNow` runs the pass one waits on, for at most 20 seconds; another plugin's runs and core's read as not there.

A run's step can pause it with a short reason, kept as its stage, until someone resumes it, or put its next pass off for up to a day. A kind can run every step as the person who started the run, or the API key they started it on: the run keeps only their id and the key's id, and before each step checks they still stand (account active, key not revoked or expired and no wider than it is, an agent's key never one with no end, every permission the kind names still held), failing the run with `RUN_STARTER_NO_LONGER_STANDS` before any work once they don't. A kind can narrow who may cancel or resume its runs with `nextly jobs cancel|resume`, on top of who may follow them; refused, the command answers `BACKGROUND_RUN_STEER_REFUSED`. Kinds that declare none behave as before.

A run between passes, handed to a pass that hasn't taken it up, is now cancelled at once rather than when that pass starts, as no step is under way.

AI: a task's `bulk` mark and `costHint` now reach the AI package with its declaration, and the AI status says of each task whether it may run in a bulk job. An AI run can be a `probe`, which says whether a saved answer exists after the same checks a run makes, calling no model and recording nothing, and can carry a `deadlineMs` that the AI package holds its call to, never past its own limit. `ApiKeyStanding`'s active answer now also says whether the key is an agent's and when it expires.
