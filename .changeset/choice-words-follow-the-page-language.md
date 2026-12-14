---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/mcp": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

A form on a page now shows the words its author didn't write in the page's language: a
dropdown's empty first choice ("Choose…"), the send button, the required marks, the
messages a send comes back to, an "Other" choice's words and why an answer was refused.
The Forms plugin ships them in English, Spanish, French, German, Portuguese, Italian and
Dutch, and a new experimental `words` option takes a site's own, per language, word by
word. The plugin SDK's `FormDescription` gains an experimental `words`, and a field an
experimental `refusal`.

A form sent with no JavaScript and refused for a field's answer now comes back to that
field, with why beside it, read with the field's label, and focus on it. The first refused
field is named, in the order the form draws them.

In the Form Builder, a choice field's default is marked on the choice's own row: a radio,
or a checkbox on each row where a dropdown takes several, which can now have several
defaults. Each choice's value is taken from its label and kept behind a "Show values"
switch, which stays on while a value was set by hand. The shared options editor offers
both as opt-in props (`defaults`, `valuesSwitch`), and a type's own settings may now set
its default themselves (`definesDefault`), so a collection's select is unchanged.
