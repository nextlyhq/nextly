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

A form's author can now give a radio list's options, or the options of a dropdown that takes several choices, a second line under the label, such as "Pay by the hour" with "Billed in 15-minute steps" under it. In the Forms builder, each such option has "+ Add description" under it; a one-choice dropdown's options show one line, so it offers none. A one-choice Dropdown also has a "Placeholder" box and a "Start empty" switch under its choices, so its empty first choice can read "Select a location", or be left out so the dropdown opens on its default or first choice. On the page, a description is drawn under its choice's label in quieter text, with its own style parts (`choice-label`, `choice-description`), and read by a screen reader as the choice's description. Choices without one are drawn exactly as before.

For developers, a select or radio field's options in `@nextlyhq/plugin-form-builder` and the options in the experimental form provider contract in `@nextlyhq/plugin-sdk/blocks` gain `description`, a select field gains `startEmpty`, and the shared options editor gains an opt-in `descriptions` prop; without it, it is unchanged.
