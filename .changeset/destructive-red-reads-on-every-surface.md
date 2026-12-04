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

Destructive actions read clearly in red everywhere, and stay red while you choose them. Delete, Unpublish, Remove and the other destructive items in the admin, Page Builder and Forms menus used to turn plain black (white in dark mode) when hovered or reached by keyboard, losing their warning at the moment of choice. They now stay red on a faint red highlight.

Light mode uses a deeper red, `oklch(0.55 0.2 25)` (was `oklch(0.63 0.19 23.03)`), so destructive text clears WCAG 4.5:1 on every surface it lands on (it measured 3.52:1 to 3.84:1), and the white label on a Delete, Discard or Unpublish button reads 5.38:1 (was 3.84:1). Dark mode is unchanged. `--nx-destructive` and `--nx-destructive-solid` keep their names; a theme that sets them itself is unchanged.

For plugin authors (experimental): `DropdownMenuItem` and `ContextMenuItem` take `variant="destructive"`. Use it rather than a `text-destructive` class name, which the menu highlight overrides.
