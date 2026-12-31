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

A coding tool can build pages for you: in a project with the Page Builder, `nextly mcp` gains six tools, on this machine and through a saved site (experimental). `list_blocks` and `get_block_schema` say what a page is built from and how each block is written, `get_page` shows a page and its waiting draft, a part at a time where it is large, and `get_site_context` the design tokens, shared styles, screen sizes, languages, collections and Layouts it can use. `validate_page` checks a whole page or a change and names the block of every problem, with nothing saved. `update_page` saves the page's draft, from the whole page or from changes of single blocks: nothing is live until a person publishes it, or a release that is planned already does. Each acts as the person the tool works for, and none publishes, deletes a page, or changes custom CSS or a page's own code. The endpoint for AI apps serves none of them.

The same six are commands under `nextly page-builder`.

For plugin authors: an operation in `contributes.operations` may say `savesDraftsOnly`. Its saves are then held to drafts, and it is handed `context.drafts`, which opens, plans and saves a change of an entry's draft with every check `nextly content update` makes. And `nextly.fields.check` takes `typesToldOfSave: true`, for the type a plugin brings to a field to judge its value as a save has it do, told which entry is changed and by whom.
