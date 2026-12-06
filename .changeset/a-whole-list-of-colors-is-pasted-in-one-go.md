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

A whole list of colors is pasted in one go. "Paste colors…", at the foot of the Design panel's Colors tab and in its ⋯ menu, opens a box that takes one color per line, written as `Yellow 50 #FFFBE0`, `Yellow 50: #FFFBE0`, `--yellow-50: #fffbe0;`, `yellow-50 = rgb(255 251 224)` or a value alone, in hex, `rgb()` or `hsl()`. Each line is read back as it is typed, with its swatch, its name (editable, "Color 1", "Color 2"… where it has none), its value and what will happen: New, Updates <name>, or Can't read this line with the reason. "Put new colors in:" picks a group or a new one, starting on the group last opened, which an import's group question now starts on too. "Add N colors" adds and updates them in the pasted order as one undoable change. `readColourLine`, the engine's reader for a pasted line, is exported from `@nextlyhq/blocks-engine` as experimental.
