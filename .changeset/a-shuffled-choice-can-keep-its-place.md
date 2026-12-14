---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/mcp": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

A shuffled radio list or set of checkboxes in a Forms form can now keep a choice in place,
such as "None of the above" last: tick **Keep in place** on the choice's row, shown while
**Shuffle choices** is on (`keepInPlace: true` on the option). The choice stays at its place
in the stored list for every visitor while the others move around it, and "Other" stays
last. With JavaScript off the choices are in the stored order, as before. A `keepInPlace`
that isn't true or false is refused on save.

The plugin SDK's `FormFieldOption` gains an experimental `keepInPlace`, which the Form block
marks on a shuffled list's choice for the provider's script; a list that isn't shuffled is
drawn as before. The shared options editor gains an opt-in `keepInPlace` prop.
