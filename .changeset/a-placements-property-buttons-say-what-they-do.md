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
"@nextlyhq/plugin-ai": patch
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

In a component placement's "Make this a property of the component", each block's row now shows two buttons at rest, each doing what it says. "Let each page change" (the component icon) makes the property with no field, and the page keeps its own copy of what it shows (words with bold, links or colours are refused, with a message that says where to make them a property instead); "Connect to a field" (the database icon) opens the field list and makes the property connected to the field picked, as the single button did before under the wrong name. In a component's own view, the "Let each page change" icon on a field labelled above its box (a heading's text, a link) no longer overlaps that field's "Connect to a field" button, so a press on one never opens the other. A page recovered after a reload no longer keeps a value for a property that was never made, which refused its Save.
