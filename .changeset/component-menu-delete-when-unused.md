---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-ai": patch
---

A component is now deleted only while nothing uses it. Delete component used to turn every copy into plain blocks and then delete the component, so pages quietly stopped following it. Now, while a page places it (directly, inside another component, or only in unpublished changes), a page chose it as its own header or footer, the site uses it as its default header or footer, or a header & footer names it, the delete is refused and says where it is used, and nothing on those pages changes. The admin's Delete (from a component's own screen and from each row of the Components list) lists the pages instead of offering to convert them, and a delete through the API is refused the same way, naming the documents that use it.

In the builder, each component in the Components panel has a ⋯ menu with Edit, Rename, Duplicate, Where it's used and Delete. Where it's used and Delete say on how many pages the component is used, by the same count as the Components list's "Used on" column, and Delete on a used component opens the list of those pages. Rename changes the name without publishing the component's pending edits.
