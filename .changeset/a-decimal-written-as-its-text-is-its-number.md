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

A decimal number written as its text, such as "5.000", is now taken as the number it names wherever a decimal is judged, so saves and restores that carry one are no longer refused with "must be a number". A decimal column can hand its value back as text, a version can hold that text, and an earlier release or an import may have stored decimals as text inside a group; restoring such a version, or saving a document whose group holds such text, failed on PostgreSQL and MySQL. Only the strict spelling counts: an optional minus, digits and an optional fraction; a plus, an exponent, spaces, a comma, NaN or Infinity is still refused, and the field's bounds are judged on the number, by its digits. Text stored in a group or a repeater is written back as a number on the next save that writes it, where that number is exactly the text; a longer decimal stays text rather than lose a digit. A decimal sent as its text is held as the number it names before the field rules judge the save, and wherever a held save or a publish compares a decimal its writer may not change, every side is compared by its number, however each spells it (a leading or trailing zero, text or a number), so the same number written either way is no change, while any other field's values keep their types.
