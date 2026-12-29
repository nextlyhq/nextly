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

From server code, `nextly.fields.check({ collection, id, data, user })` says whether a change of an entry, a new entry (without `id`) or a Single (`single`) can be saved as the person or the API key it names, before anything is saved (experimental). It answers every problem at once, each with its path, a code, a sentence and, where that can be said, what is needed there: an unknown field, a value of the wrong kind, a choice there isn't, a link to an entry they may not read, a field they may not change. A field they may not change is no problem inside a group or a row where it is given as they read it. A field kept from them is answered as one that isn't there, as in `nextly.fields.describe`, and `overrideAccess` changes nothing. Somebody who may read the entry and not save it is answered `not-allowed`.

It also completes what a save writes whole. Give a group as the parts that change, and a row of a list as its `id` and the parts that change; `data` in the answer has the rest, read from the entry as they read it, its waiting draft where they may see it. A row left out of its list is a problem unless `removeRows` names it. Save that `data` with the `_rev` the change was made from. It is for saving: it can hold fields marked hidden, and values as they are stored, before a read hook changes them or leaves them out, so don't show it or hand it to an app. The save has the last word: hooks, a field's own `validate`, a value that is taken already, the revision, a workflow's steps, and whether a value every language shares can wait while another language is published, are asked there alone.
