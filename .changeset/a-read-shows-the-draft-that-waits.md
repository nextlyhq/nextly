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

`nextly content get` shows the draft that waits to be published with `--draft` (experimental): the changes saved to a published entry or Single and not published yet, for someone who may change it or publish them. So do `nextly posts get <id> --draft` and the MCP tool `get_entry` with `draft`. It can't be given together with `--status`.

A read now says which words it shows. Someone who can read the draft and didn't ask for it is told so: the answer has `_draft: "waiting"`, a sentence that says how to read it, and no revision (`_rev`), which comes with the draft, since the next change builds on it. `nextly content list` and `find_entries` mark such an entry the same way, and the table says `draft waiting` beside its status.
