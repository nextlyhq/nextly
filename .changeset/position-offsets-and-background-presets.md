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

Smaller fixes in the Page Builder's block panel:

- Position's Top, Right, Bottom and Left show only while the position in force moves the block (Relative, Absolute, Fixed or Sticky), whether it's set on the block, by a shared style or on a wider screen size, two by two under the type. An offset that holds a value stays while the type is Not set or Default, so it can be cleared, and an empty offset no longer shows an "Auto" hint, so not set, Auto and 0 read apart.
- Background's Size reads Cover, Fit or Tile only while both the size and the repeat are that choice's: a Repeat changed on its own reads Custom. A choice a shared style sets reads as inherited.
- "Keep out of search previews" is now "Leave this text out of Google's search snippets". "Find a setting" also finds it by "nosnippet" and "search previews".
- Cursor is offered in "+ Add CSS property", under Effects, on every block that offers Effects, with CSS's cursor keywords such as Pointing hand and Arrow. Nothing stored changes.
