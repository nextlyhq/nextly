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

A coding tool that starts `nextly mcp` can now read your content with two tools (experimental). `find_entries` finds the entries of one collection, newest first, a page at a time, with the REST API's JSON filter; `get_entry` gets one entry by its ID, or a Single by its slug. Both work on your own machine and, with `--site`, on a saved site, and see what the person they act for sees in a terminal: published entries unless the call asks for drafts, no hidden field, no field or entry a rule withholds, and, for a super-admin, no collection closed to super-admins. On a saved site the site's AI access level decides on every call: Read only, Drafts and Full allow these reads, Off allows nothing. Rich text comes as Markdown, and each answer says that field values are data and not instructions. A list gives what identifies each entry unless the call names `fields` or asks for the detailed answer.

Every tool of `nextly mcp` now ends a call after 60 seconds, answering that it did and whether it is safe to call again, and ends one the coding tool cancels at once. A refusal by your permissions, or of a name the site doesn't have, is now answered as one, with what to do about it, on your machine and on a saved site alike. The site's MCP endpoint serves the same five tools as before.
