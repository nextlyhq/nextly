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

Under per-language storage, a held translation of a field holding one field-group instance (a zone, or a group) now belongs to that instance. Before, it was laid on whatever instance the shared part held, so replacing a stored instance with a new one and publishing every language lost the default language's text, and text written for a replaced instance could land on the new one. A held translation is now kept by the id of the instance it was written for. A translation written for an instance the shared part has since replaced stays in that language's held change, shown nowhere, until the language publishes or discards; if the instance comes back under its id, the translation does too. Held translations saved before this release are read as before, on the instance the shared part holds, and the language's next save keeps them by that instance.
