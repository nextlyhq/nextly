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

A Form's fields keep their names. A field's name, the key its answers are sent under, is now written when the field is added and kept from then on, so renaming its label, translating it or moving the field no longer changes it. A form saved before has each field's name written as it is sent today, so submissions and anything reading them keep their keys. New fields are named "New field", "New field 2", "New field 3"…, and at 100 fields "+ Add field" says "A form holds up to 100 fields." beside it.

A long label no longer runs past the right panel: its row stays within the panel, cut with "…", and shows the whole label on hover. On the page, one long unbroken word in a form's label, its button or the message after sending wraps inside the form instead of running past its edge.

The Icon block's Content tab leads to its size in Style › Size, and an icon is now marked **Decorative** (hidden from screen readers) or given a **Screen reader label** for what it means. A new icon starts decorative; an icon saved before reads as it did, decorative with an empty label and named with one. A linked icon is never decorative.

A right-to-left page previews right to left on the canvas whatever the admin's language: a translated page in the direction of the language being edited, any other page in the direction of its own words unless the site's layout sets one. Titles in the Pages panel, the page switcher and Layers, and a Form's field labels in the panel, each read in their own direction beside English ones.
