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

In the page builder's block panel, a value set on the block is marked by a dot before its setting's name that is always shown, not only while the setting is pointed at, and the ↺ on its row removes it; clicking a setting's name never changes its value. A value that comes from elsewhere reads clearly in its field, no longer faded as if disabled, with where it comes from after it or under the setting's name ("from Hero style", "from Desktop", "from site"). A section holding values says how many ("Spacing · 2 set") and opens as you last left it, else only when it is the tab's first, never just because it holds values. The "Only changed" filter is now "Set here", and while it is on, "Show all settings" under it turns it off.
