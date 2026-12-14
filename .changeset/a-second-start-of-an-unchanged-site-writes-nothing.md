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
"@nextlyhq/mcp": patch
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

A site whose visitors may not read its pages now gets its starter header and footer and its default Layout. Until now its starter footer was refused, because the footer's Pages column sorts pages by a field those visitors can't see. The seed then made the header, deleted it again, and did the same on every start, which wrote rows each time. The seed now makes the footer first. If the footer is refused for that reason, it makes it once more without its Pages column and keeps the rest as designed. A start of a site that hasn't changed writes nothing. Starter headers and footers already stored are never rewritten, and every other site's starter is unchanged.

For plugin authors: `createTestNextly({ seedPublic: true })` from `@nextlyhq/plugin-sdk/testing` now boots in the same order as a real site. Work a plugin starts during the boot, such as a seed begun in `onReady`, gets the instance only after the Public role's grants are seeded. Each test boot also forgets the instance an earlier boot in the same process left behind.
