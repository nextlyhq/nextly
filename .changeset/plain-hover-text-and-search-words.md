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

Hovering a style setting in the page builder's right panel now says what it does in plain words ("Space inside the block's edges.", "The widest this block may get."), followed by the CSS it writes, instead of the style catalog's developer notes. The catalog's notes are unchanged and still document the CSS for plugin authors. A setting with no plain words of its own shows its label instead. Several messages are rewritten in plain words: a dragged padding side set by a variable ("This side uses a variable. Change it in the Style tab."), a copied or saved selection with a repeated anchor ("Two blocks have the same anchor name. Change one in Advanced."), a disconnect that changed underneath ("This connection changed. Try disconnecting again."), an anchor already in use, a component inside its own selection, a value the panel has no field for, and a component's slot row. The notes about who may set a collection template's address now name the “Manage template routing” permission, the same way in every place. The editor's ⋯ menu and Page settings say "Open in the content editor". A Grid's Minimum width shows "Auto" when empty, not a made-up width. Industry words still find renamed things in "Find a setting", the Add panel search and the command search: class, breakpoint, z-index, object-fit, navigator, structure, dynamic data, bind, template, token and insert each also search for the plain word.
