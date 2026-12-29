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

A plugin can keep part of itself for the sites that list it (experimental). Under `whenAllowed`, keyed by one of the capabilities a site lists plugins for (`rawSql`, `login` or `aiAppPasses`), a plugin declares the capability and what it does with it: its own tables and their migrations, routes, jobs, schedules, services, limits, audit kinds, auth hooks and an `init`. Where `nextly.config.ts` lists the plugin, the part is merged into it and the plugin starts as if it had always declared it. Where it doesn't, the plugin starts without the part. `nextly plugins info` shows each part, whether it is on and the line that turns it on. A part that brings tables needs `nextly migrate` once after the line is added, before the next production start. Taking the line out keeps the tables and their rows, `nextly migrate` says so, and `nextly migrate:status --plugin` lists the part's migrations as `applied (part off)`. What the site's own migrations or roles carry, such as a collection, a permission or a field on other content, is refused in a part and belongs in the plugin itself. A plugin whose definition throws while it is read is refused by name.
