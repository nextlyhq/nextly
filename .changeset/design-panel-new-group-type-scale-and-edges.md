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

The page builder's Design panel gets three small fixes:

- In Colors, a group made with "+ New group" and left without a name, by Escape or by leaving the name field with no name taken, goes away again, leaving the list as it was. A group given a name stays, and Escape while renaming a group keeps it.
- In Text, the type scale shows every size in px, a fixed size and a fluid one alike ("36 / 1.2", "32 → 48 / 1.17"), whatever unit it is written in; the value as written is in the size's tooltip. The style guide's type sizes read the same way.
- The style guide's color swatches and the box-shadow preview card have a neutral 1px edge inside them, visible in light and in dark, so a white or very light color shows its bounds.

Nothing stored changes.
