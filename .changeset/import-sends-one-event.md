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
"@nextlyhq/storage-uploadthing": patch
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

An import or restore no longer sends a webhook, event or cache refresh for each entry it writes.

While a data run writes entries, none of them sends `entry.created`, `entry.updated`,
`entry.published`, `single.updated` or any other per-entry webhook, runs any hook, announces
`collection.<slug>.created` or `.updated` in the server, or refreshes cached pages. When the run
ends, finished or cancelled part-way, it sends one `data.imported` webhook event with the run's id
and how many entries it made and wrote over in each collection and Single, refreshes every page it
made stale at once, and announces `data.imported` in the server for plugins to rebuild what they
keep from it. A webhook receiver that keeps another system in step entry by entry should handle
`data.imported` by syncing the collections it names. Validation and field access still apply to
every entry, and each entry's history still records the change. Nothing can start such a run yet:
imports and restores that use it come in later releases.
