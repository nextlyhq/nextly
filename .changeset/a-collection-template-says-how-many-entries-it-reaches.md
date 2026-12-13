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
"@nextlyhq/mcp": patch
---

Editing a collection template says what an edit reaches. The Previewing strip over a collection template's canvas is now one bar, drawn in the warning amber the header-editing bar uses: "Editing the Post template · changes show on 40 posts · Previewing", then the post picker it kept, with "New post" and Shift+Alt+Down/Up. The count is exact, the posts that follow the template, and hovering or focusing it says how many have a design of their own. An entry's own design keeps its plain Previewing row.

"Open the Post template" on a post's Design card opens the builder previewing that post, not the most recent one.

The first time an author types plain text into a block of a collection template, a hint appears beside it once: "Same text on every post. Connect it to a field?", with "Connect to a field", which opens the field picker for that text, and "Keep it". It is remembered per author on that device.

The Page Builder's templates panel read (`GET /templates/panel`) now answers each template's `use` with `total` (every entry of the collection) and `own` (entries with a design of their own) beside `entries`. Additive. `@nextlyhq/builder/shell` exports `RepeatedTextHint` (`@experimental`).
