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
"@nextlyhq/storage-uploadthing": patch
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
---

A new Text, Heading, List or Quote holds no words. It shows gray placeholder words on the canvas instead ("Type text…", "Type a heading…", one empty "List item", "Type a quote…" with "Who said it" under it), so typing replaces them and nothing is added before what is typed. The placeholder never appears in a preview or on the published page. A new Button still reads "Get started", but it no longer links to a made-up "/signup" address: Page checks lists it as "Button has no link" until a link is chosen. Blocks already on a page keep their words and links, and the Add panel still shows sample words in its previews. Block authors can name a placeholder for a text prop with the new, experimental `placeholder` option.
