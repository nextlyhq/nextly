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

`nextly content create` and `nextly content update` save an entry or a Single as a draft, on your machine or on a saved site, and never publish (experimental). Every collection has them under its own name too, such as `nextly posts create`. An update names the revision it was made from (`--rev`), and is refused where somebody changed the entry since or has it open in the admin. Rich text is given as Markdown, whole or as single edits. Under a collection's own name, each plain field has a flag, the same on both commands, and a rich text takes a Markdown file: `nextly posts create --title "Spring menu" --body-file spring.md`.

`nextly agents setup` has your coding tool ask you before each of these commands on a live site.

`updateSingle` takes `_rev: "new"` to make a Single's first document, and is refused where there is one already.
