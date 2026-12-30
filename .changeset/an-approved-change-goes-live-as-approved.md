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

Under a review workflow, an approved entry or Single goes live as it was approved, also when it holds field groups: with Publish, from the list and in a release. A value changed after the approval is still refused, and the refusal now says what to do: save the change and have it approved again. A new row in a field group holds its default values as soon as the change is saved, so the reviewer sees them. If a change with a new row is already waiting when you update, save it once more and have it approved again; every other approval stays valid.

On a translated page whose field groups hold text, an approval publishes the language that was saved last. Another approved language is refused until you change something in it, save it and have it approved again; saving it without a change does not help.

On a page without translations, "Choose what to publish…" and "Publish without review…" publish exactly what Publish does: every value of the language the page is open in. The window names the language it publishes, says whether a change goes live, and names the languages whose text stays waiting. `nextly.publish()` with the shared part of such an entry does the same, in the default language or in the one `locale` names.

A Single without translations is published in one language while a change in another language waits, as a collection's entry is: the language you publish goes live, and the other one's text stays waiting.
