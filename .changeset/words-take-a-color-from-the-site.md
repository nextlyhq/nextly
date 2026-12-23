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
"@nextlyhq/plugin-ai": patch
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

Words in a Text, a Heading or a Rich text can take a color and a highlight from your site's own colors. Select words on the canvas, or in a Rich text's full editor, and press **Text color** or **Highlight**, then pick a color by its name. The words keep a link to the color, so changing it in Design changes them everywhere, and "where used" counts them.

A new switch in the page builder's Settings, **Custom colors for words**, lets words in a Text, a Heading or a Rich text take any other color too. It is off until someone who manages the site turns it on, and is then for roles that may use custom values: a save that gives words a custom color is refused to any other role. Words that already have a custom color keep it and show in it either way.

A Text or a Heading whose stored words already have a color or a highlight, from an import or the API, now shows it. Before, only a Rich text did, and saving a Text or a Heading removed it. Fonts, sizes and every other style are still left out of both.

For code that uses these packages:

- `toOneParagraph` in `@nextlyhq/blocks-engine` keeps a run's `color` and `background-color` in its `style`, where it used to remove every style, and no longer counts them as `dropped`. Draw that style through `readInlineStyle`, which checks it, rather than writing it to a page yourself.
- `BlockToolbar` in `@nextlyhq/builder` has a new optional prop, `customWordColours` (off unless you set it), which offers **Custom color…** for selected words.
