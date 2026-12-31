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

A page's title is any text, kept as typed and shown as text: "Why <h1> matters", an Urdu title or a title of symbols are ordinary titles. One limit of 200 characters now holds in New page, Rename, Page settings, Details and the API, counted as people see them, so an emoji, a flag or an Urdu letter with its marks is one character, not two or more. From 160 characters the Title field says how many are left; past 200, what was typed stays in the field and the field says "Title must be 200 characters or less." A title that is empty or holds only spaces or zero-width characters is refused on the Title field. When a title would give the fallback address, New page says beside it "This page will use /page. You can edit the address." A copy's "Copy of …" title is shortened at a whole character, never inside an emoji, and on MySQL a title too long for its column is refused with "This title is too long to save. Shorten it." rather than failing as the database refuses it.

**Compatibility:** a page whose stored title is over 200 characters keeps it through every save that leaves the title as it is, and meets the limit only when the title itself is changed. `@nextlyhq/blocks-engine` adds `countCharacters`, `charactersOf`, `firstCharacters` and `isInvisibleText`, the one count of characters as people see them (Unicode grapheme clusters, by `Intl.Segmenter`) that every text limit uses.
