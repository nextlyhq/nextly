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

Words' colors in the page builder hold up in three more cases. The panel's text field shows the site's colors for the admin's current theme after the theme changes while the field is being edited. After a save of "Custom colors for words" in Settings, the switch shows what is stored once it is read again, even where someone else changed it in between. Where the read of what an author may do fails, "Custom color…" is not offered until a read succeeds.

In the page builder's Design panel, adding a text style puts keyboard focus on its new row even when the row is drawn a moment after the form closes, where it used to go back to the Add button. In Details, the page address in the Design card reads clearly under any brand color. The top bar no longer shifts by two pixels between Page and Details.

Widths read the same everywhere. The lists of a width field say a width in px and draw it as its share of the screen, as the Design panel does, so Reading width and Content width no longer look alike. Content width stays marked as the site default after its code name is changed. A width whose code name starts with "line-height." stays in Widths and is edited as a width.

A design change or a publish now also reaches the first visit to a page the build did not list. Such a page is served from its route's stored shell, which can hold a copy of the site's styles that its own cache tags do not name. The page cache now also judges a stored page by the cached reads inside it, so the shell is rendered again after the change instead of showing the old styles once. Where a stored page is in a form the cache does not know, it is judged by its own tags, as before.
