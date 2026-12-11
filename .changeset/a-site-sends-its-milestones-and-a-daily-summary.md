---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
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
"@nextlyhq/mcp": patch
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

A running site now sends anonymous usage data from its own server: three first-time milestones (its first admin account made, with the answer to "How did you hear about Nextly?" when the setup screen asks it; its first collection; its first published document), each once in the site's life, and at most one small daily summary on a day it receives requests (Nextly version, database type, the number of collections, Singles and published documents as ranges, Nextly's own plugins by name and others only counted, and the site's environment). Nothing is sent from a browser, in a request's own time, under a test runner, with `CI` set, while the site is held, or while its "Share anonymous usage data" switch is off. A site that already had its first admin, a collection or a published document before this release never reports those milestones. Turn it off in Settings › General › Usage data, or set `NEXTLY_TELEMETRY_DISABLED=1` (or `DO_NOT_TRACK=1`) on the server. Site events now name the site's environment (`local`, `staging` or `production`) where they named a role.
