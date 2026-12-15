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
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/builder": patch
"@nextlyhq/module-specifiers": patch
---

Blocks whose connection no longer fits are now called missing fields. The Page Builder menu item, the overview line and the page itself say "Missing fields", and the item is left out of the panel while nothing is missing. Each row of the page offers "Pick another field", which opens the editor at the block with the field picker open, and "Disconnect", which removes the connection and keeps the fallback, refused if the page changed meanwhile. A connection whose field is gone can now be removed inside a list and in a collection template without naming an item or entry, through the page actions API too. The field picker now lists an entry's own fields in a collection visitors may not read, each marked "Not public"; before, it said the entry could not be read. A plugin menu item with a `badge` may set the experimental `hidesAtZero: true` to be left out of its panel while the badge reads 0; without it, items are listed as before.
