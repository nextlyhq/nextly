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

Several colors on the Design panel's Colors tab can be chosen and moved to a group, or removed, in one action.

- Shift-click chooses a range of colors, Cmd-click (Ctrl-click on Windows and Linux) adds or drops one, and Shift+Up and Shift+Down choose from the keyboard. A chosen row shows a tick.
- While two or more are chosen, a bar takes the place of the tab's foot: "N selected", "Move to group ▸", "Remove…" and "Clear". Escape or Clear end the selection.
- "Move to group ▸" lists the groups, grays the one they are all in already, and offers "New group…". The colors move in the order they were listed, as one Undo step, and the notice that says so offers Undo too.
- "Remove…" says first which colors stay: a built-in color is never removed, and a used one stays, named with where it is used. The rest are removed in one step through the same check as "Clean up unused…".
- Read-only roles cannot choose colors.
