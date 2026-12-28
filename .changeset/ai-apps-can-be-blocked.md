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

The MCP plugin can block an AI app (`@experimental`): someone who holds "Manage AI access" blocks and unblocks it by its client ID, through `GET`, `POST` and `DELETE` on `<path>/blocked-apps` under the MCP endpoint. Blocking ends everyone's connection to the app at once, keeps the drafts it made, and lets nobody connect it until it is unblocked; both are on the audit log. An API key is refused, whatever it holds. The addresses are served together with AI app sign-in, which isn't served in this version, so nothing changes for a site yet. The blocks are kept in a new table, `mcp__blocked_apps`, which comes with the endpoint: a site with `enabled: true` runs `nextly migrate` after upgrading.
