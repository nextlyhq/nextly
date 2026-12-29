---
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/plugin-commerce": patch
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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

The AI apps people connect through the MCP plugin have their part of the list of connected apps and devices (`@experimental`): each with its host, what it may do, when it was last used and when it ends, and revoking one ends its access at every address of the site. The list comes with AI app sign-in, which isn't served in this version, so nothing changes for a site.

A plugin's optional part (`whenAllowed`, `@experimental`) can bring `contributes.connections`: connections kept in the part's own tables are listed where the app lists the plugin, and a site that doesn't has no such list.
