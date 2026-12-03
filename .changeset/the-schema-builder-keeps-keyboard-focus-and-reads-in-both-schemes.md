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

The Schema Builder works better from the keyboard and reads better in both color schemes:

- **Adding a field:** after choosing a type and a label, focus lands in the new field Label in its settings. Closing the picker without adding returns focus to what opened it; from the "+" between two rows, that is the row below.
- **Closing the settings drawer**, by ✕, Escape, Back or Close, returns focus to the field row. Escape now closes the docked drawer too.
- **Row descriptions:** each row tells screen readers the key that adds a field below it ("/") and the keys that open its actions (Shift+F10 or the menu key).
- **Target sizes:** the system fields Hide button is at least 24 pixels tall.
- **Text:** a saved field fixed name, placeholders in the settings drawer and the system fields chips read at full strength, at 4.5:1 or more.
- **Edges:** the settings drawer text boxes, its width buttons and the "Add field here" target draw their edges at 3:1 or more against their background.
- **Field picker (experimental):** `FieldPicker` takes an optional `onCloseAutoFocus(event)`, so a host can choose where focus goes as the picker closes; `preventDefault()` keeps its own placement. Absent, focus returns to what opened the picker, as before.
