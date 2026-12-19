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

Saving a live Single in the editor, and then publishing it, no longer empties its live content.

**What could be lost, at least since 0.0.2-alpha.95:** the live texts of a Single, those in its groups and repeaters included, and in some cases the title as well. On sites that set up no languages, other fields, such as the author, went too. Collection entries were not affected.

**When:** a change to a live Single was saved as a pending change. The form then showed empty fields and the old values of shared fields, such as the author, and could record that by itself. "Publish changes" in that form put the empty fields live.

**Until you update:** after saving a Single, reload the page before you publish. Saving, reloading and then publishing kept every value. If the page offers unsaved changes after the reload, don't restore them: they can be the empty fields. After updating, such an offer says how many fields it would empty.

**How to find and restore lost values:** update first, then restore. Look for live Singles with empty texts or an empty title. In their history, restore the version before that publish, check it, then publish. Where the history no longer goes back that far, the values have to be entered again.

**For code that uses the API:** a save that is held as a pending change of a live Single now answers with that pending change, marked `_isWorkingDraft`, instead of the live content. Collection entries already worked this way. `afterChange` hooks are unchanged: they are handed the live content.
