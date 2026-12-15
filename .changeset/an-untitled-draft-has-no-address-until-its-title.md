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

A draft saved with no title has no address until it gets one, and then its address is made from that title. In a collection with Draft/Published, a draft saved with no title, no `name` and no address of its own used to get a generated address like `entry-1797311722158-4hehf5`, and kept it once it was titled, so it went live at that address. Now it is stored with no address (`slug` is `null` in the REST and Direct API answers), and the first save that gives it a title, or the save that publishes it, makes its address from the title by the usual rule, numbered where the address is taken. The admin's address field follows the title on such a draft. An address someone typed, whatever it looks like, and the address of an entry that has ever been published never change by themselves. Until it has an address, an untitled draft has no preview link, and publishing it is refused naming the title, as before (where the title is optional, publishing gives it a generated address). If you wrote your own `preview.url` function, it now sees `slug` as `null` for such a draft: return no URL for it (for example ``url: entry => (entry.slug ? `/blog/${entry.slug}` : null)``). Collections without drafts, collections built in the Schema Builder, collections whose title is declared unique, and an address kept per language keep giving an untitled entry a generated address at once.
