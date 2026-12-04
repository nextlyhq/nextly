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
"@nextlyhq/mcp": patch
---

Agent tools follow the site's approval page. An action that waits for a person's yes on the site's approval page is never offered to AI apps. If one reaches their door anyway, it is refused before it runs, with the admin and the `nextly` CLI named as where to do it, and an AI app's own "Allow?" answer never counts as that yes. Where such tools are served, on a site's command door, they carry Claude Code's "requires user interaction" flag, so the coding tool asks before every call as well. A long action now answers with its background run. An app that declares the Tasks extension gets a task, which it follows through the run's status and cancel actions. Any other app gets the run's ID and the names of the tools that report its progress and stop it. No tool offered today waits for the approval page or runs in the background.
