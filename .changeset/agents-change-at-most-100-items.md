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

On a live site, one agent may change at most 100 items in any 10 minutes through the site's command door, not counting more that a person approves. Each item a run changes counts, a plugin's operation that doesn't say how many it changes counts as 100, and a run that waits for a person's approval counts when it is asked for. Past the limit a run is refused before anything is changed, saying how many are left and when to try again (`AGENT_CHANGE_LIMIT_REACHED`). While the site can't count, agents' changes are refused (`AGENT_CHANGES_NOT_COUNTED`) and people keep working in the admin. A person's own sign-in, an ordinary API key, and staging sites aren't held to it. The count is kept in the site's [limit store](https://nextlyhq.com/docs/configuration/limit-store): with the default in-memory store each server process counts for itself, and with `rateLimit.store: "database"` they count together.
