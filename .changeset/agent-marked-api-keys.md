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

An admin can mark an API key as an agent's key when making or editing it (Settings › API keys), and the keys list shows the mark. A marked key's calls count as an agent's: the activity log records them as an agent acting for the key, while AI access is Off (or `NEXTLY_AI=off` or the config's `ai: "off"` holds it there) the key is refused with `AGENT_KEY_AI_ACCESS_OFF`, naming the switch, and on the command door it is held to the AI access level as an agent pass is. It is still an API key, so it never approves or requests changes in a workflow, publishes without review, makes preview links, accepts a suggested translation or marks history. Every existing key stays an ordinary key; run `nextly migrate` to add the mark's column to an existing database, and until then keys keep working as before.
