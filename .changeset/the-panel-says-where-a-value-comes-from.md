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

The page builder's right panel is quieter and says where values come from. An empty style group no longer says "Nothing set here yet.". A choice's explanation ("As wide as its content.") shows only right after the choice is made, and is the choice's tooltip otherwise. An inherited value wears a short tag naming its source ("H1 · site text", "Text style", "Hero", "site default"), with the whole source in its tooltip and accessible name. A value that reads a site variable is shown by the variable's name and value ("Surface · Hero"), never as code. The Anchor and CSS classes hints and the spacing legend are tooltips that open on hover, keyboard focus and a tap. A block's contrast reads in the Design panel's words ("Readable as text · 8.60:1"), and the notes under a colour take room kept for them, so nothing below moves when one appears. Min and max width and height sit side by side from a 320px panel.
