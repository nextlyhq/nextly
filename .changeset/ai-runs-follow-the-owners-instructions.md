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
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-ai": patch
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

`@nextlyhq/plugin-ai` now keeps the site's own instructions for AI and sends them with every AI task's run: one brand voice, a list of protected terms (words a model must never change or translate, such as product names), and an instruction for a collection or Single or for one of its fields. A run's request carries them in its instruction part, never its data part: the brand voice, only the protected terms the content sent uses, and the instructions for the run's collection and for each field it sends. They are kept as content in a new collection, `ai-instructions`, with a version history per part recording who saved it, and they travel in exports and copies to other sites, as keys, budgets and the usage ledger never do. People who hold "Manage AI settings" read and change them through the package's `/instructions` routes, and people who hold "Use AI" alone read the brand voice and the instructions for the collections and Singles they may read, never the protected terms or a field's instruction; the collection answers no one through Nextly's own collection API. The brand voice and each instruction hold at most 2,000 characters, each protected term 100 and the terms together 2,000, counted in Unicode code points, and a longer one is refused with a plain message; one run carries at most 16,000 characters of them, and a run whose instructions come to more is refused before anything is sent. A run's content is now gathered before the site's instructions, which is what lets them list only the terms it uses. The collection's table comes with the app's migration: run `nextly migrate:create --name ai_instructions`, then `nextly migrate`, after upgrading.
