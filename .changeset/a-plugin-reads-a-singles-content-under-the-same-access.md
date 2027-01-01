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

A plugin can read a Single's content through `ctx.services.singles.get(slug, read?, opts?)` (experimental), as the system, as a person (`as: "user"` with `user`, or a `principal`) or, naming nobody, as a visitor. The read is judged as a collection read through `ctx.services.collections` is: the Single's one access decision, then its read hooks and its fields' read rules, where the system skips the access decision and the field rules. `opts.locale` and `opts.fallbackLocale` choose the language of a translated Single. `read.draft` asks for the waiting draft, which only a reader allowed to edit or publish the Single, or the system, is given, and `read.status` chooses lifecycle states with a collection read's defaults. `read.status` is no permission check: anyone who may read the Single, a `principal` included, gets unpublished content by naming `"all"` or `"draft"`, and only a visitor is held to published content, so do not pass on a value from a request. A Single nobody has written to answers its default document, built and not stored: the read creates nothing. Where such a Single keeps drafts, its defaults are a draft: a visitor and a person are told it is not found, and only the system, or a person or `principal` whose read asks for unpublished content, is given them.

`ctx.services.singles.list()` now gives each Single's own settings (`localized`, and `status` for one that keeps drafts) and its schema marker, `schemaHash`, the hash of its fields a collection's record also carries. Each listed field now gives its `label`, `required`, `relationTo` and `localized`, where `localized` answers whether the field's values are kept per language on that Single.

**Compatibility:** additive. The new read and the new members are experimental, and `PluginSingleReadOptions` is exported from `@nextlyhq/plugin-sdk`. A listed field now carries `required`, which the listing withheld before; a field's plugin options are still not published.
