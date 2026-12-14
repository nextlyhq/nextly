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

A block given Fit or Fixed width now stays where its parent puts its blocks, instead of moving to the left: centered in a centered Section, at the end under one aligned to the end. While its width is Fit or Fixed under a Stack, a stacked Row or a Grid, a new Align row under Width offers the parent's place, named after the parent ("Section's", "Box's", "Column's", "Card's"), then Left, Center and Right for this block only, each showing the CSS it writes on hover. A block shown inline, such as a Button, gets no Align in a Stack's normal flow, where its margins can't move it. Pages built before this change keep their Fit and Fixed blocks on the left, which now reads "Align: Left", until the author picks the parent's choice.
