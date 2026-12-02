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

A border's width is one value with a "Same on all sides" toggle, on by default: the one value sets all four sides, and its Reset clears them together. Turning the toggle off lists Top, Right, Bottom and Left, in that order, each set on its own; a border whose sides already differ opens with it off, and turning it on again gives every side the top one's value in one undoable step. A radius's "All | Corners" now keeps its value as the form changes (one radius becomes the same radius on each corner, and back from Corners the top left one's value goes to all four), and four equal corners open as All. A Button's and an Icon's Size, and a Section's Padding presets, read "Custom" while their values were changed elsewhere, with what those values hold in its tooltip. What is stored is unchanged: four border widths stay four, so stored pages render the same.
