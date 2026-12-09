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

A radio list or a set of checkboxes in a Forms form can now shuffle its choices for each
visitor, "Other" kept last (`shuffleChoices`), and a set of checkboxes can ask for a number
of picks (`choiceLimits: { min, max }`, "Fewest picks" and "Most picks" in the builder).
The rule is said under the field in the page's language, the browser holds the send until
the count fits, and the server refuses any other count, beside the field with no JavaScript.
Limits that can't be met are refused on save.

The page script orders a shuffled list in a shadow root of its own with manual slots, so the
page's markup is never moved and hydration sees it as drawn; the list stays out of sight
until ordered, shown in the stored order if the script never runs, and is never hidden with
JavaScript off or in print. The plugin SDK's `FormFieldDescription` gains an experimental
`shuffle`.
