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

Once any language of a translated entry or Single is live, a save that changes a shared value waits for a publish that includes the shared part, from whichever language and whatever status it names, a restore, batch save and server-side save included, and its field groups and many-to-many links count as shared values too. That publish asks the shared part's permission, which needs someone allowed to publish every language. A one-language publish that changes a shared value, in what it sends or in a held change it puts live, is asked as a publish of the shared part too, the default language's included while another language is live. Kept whole, such a save in another language is held as that language's pending change, so API readers see it with `draft=1`. A save that unpublishes its language while changing a shared value another live language shows is refused with the two steps to take instead. A held Single save no longer expires cached pages or records `single.updated`, and a held Single save that changes many-to-many links is refused with what to do instead: publish the change directly, or make the link change in a publish.
