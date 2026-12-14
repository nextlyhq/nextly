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

Padding and Margin in the page builder's Style tab now show as two linked rows, "Top & bottom" and "Sides", in place of the spacing box and its popup. Each row picks one of the site's named spacing steps (for a Section: None, Compact, Normal or Roomy) or "Custom…", a number with its unit shown as "Custom · 24 px"; "Set each side" shows Top, Right, Bottom and Left on their own rows, and "Link sides" links them again, keeping the top and left values. A row with no value of its own shows the value in force, greyed, with where it comes from ("Normal · site default"), and an empty gap shows the space the block puts between its blocks; a value set on the block has a dot in its picker and Reset beside it, a linked row whose sides hold different values reads "Mixed", a value that grows with the screen says so and what it is now ("72 px on phones to 120 px on desktop. Now 96 px."), and CSS names show only while "Show CSS names" is on. Stored spacing draws exactly as before.
