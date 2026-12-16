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

A draft saved with no title keeps its title empty, and the admin calls it "Untitled". In a collection with Draft/Published, a draft saved with an empty title used to take its generated address as its title, so it was named like "entry-1797311722158-4hehf5" in the entry list, the editor and the page builder. Now only the address is generated; the stored title stays empty, and the REST and Direct APIs return it empty. The entry list, the editor, the version history, the translation page, the dashboard's Recent entries, relationship pickers and the page builder's title switcher say "Untitled". Publishing an entry with an empty title is refused, naming the title: a REST or Direct API create in such a collection that sends `status: "published"` with no title (and no `name`) used to succeed with its address as its title, and now answers with a validation error on `title`, so send a title when publishing. A collection whose title is declared unique keeps filling an empty title from its address, so two untitled drafts can still be saved; collections without drafts are unchanged. An empty title no longer hides an entry's `name` when its address is made: the address comes from the name.
