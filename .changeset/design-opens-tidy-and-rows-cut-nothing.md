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

The Design panel opens tidy. The first time an author opens a tab on a site, only its first group is open. Every folded group shows its name, how many it holds and a summary: a strip of swatches for a group of colors, the smallest and largest size for spacing and type sizes, each corner for radius, the font names for fonts. An author can keep as many groups open as they like, and the panel opens them that way again on that site. Each tab's search says what it searches: "Search colors", "Search text", "Search spacing", "Search styles".

No row cuts its name or its value. A long name wraps onto a second line, and where the panel is narrow, the value goes under the name. Only a name longer than two lines is cut, and the row's tooltip shows it in full, with how widely the variable is used ("Used in 14 places", "Not used" or "Not counted yet"). A color row shows its swatch, its name and its hex. The Site text rows wrap the same way, with the sample under them.

A row's ⋯ shows while the row is pointed at, while it has keyboard focus, and while its menu is open. The tooltip no longer opens, and stays, when an editor or a menu closes and hands focus back to its row. In the color, type size, group and block style menus, every item has an icon, lines separate the kinds of action, and Remove comes last, in the danger color. An item that can't be used now is grayed and says why, such as "Already the built-in value".
