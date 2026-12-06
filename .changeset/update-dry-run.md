---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/mcp": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

Plugins can try an update before making it: `ctx.services.collections.updateEntry` takes `dryRun` (experimental), which makes the update in full, as the caller, and rolls it back. It answers the entry the update would store, the way the update itself stores it: a publish answers with the pending changes it puts live, and an update in a language answers in that language. Nothing is saved, and no `afterChange` hook, event, webhook or cache revalidation follows. A `within` function reads what the update would leave inside its transaction. The hooks a dry run runs are told so through `DRY_RUN_CONTEXT`, so a hook that sends an email or calls another service can leave that to the real update.

In the Page Builder, the question asked before publishing a template now answers for the template's pending changes, including a changed address, rather than for the live template. A page or component action that publishes, asked as a dry run, now answers for the pending changes it would put live and in the page's language; before, a page action in a language other than the default was refused.
