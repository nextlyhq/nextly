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

An AI task can keep its result as a suggestion: with `resultGoesTo: "suggestion"` it waits beside the one field its run names (`target.field`) and writes nothing to the entry. A suggestion is shown only to somebody who may change that field and is shown the whole of it and of every field the task read; to anybody else it isn't there. Once a field it was made from holds another value, and where its run was given an `input`, only the person it was made for is shown it. The AI package's `GET /suggestions` lists an entry's, each beside the field's value now, and `DELETE /suggestions/:id` dismisses one; one nobody decides on goes after 30 days, and sooner where its field or its entry is gone for good. The activity log says when one is made, dismissed or replaced by a newer run's, to whoever may read the log's settings records and that entry; a plugin's own audit kind asks the same with `heldToEntry`. The package has a migration to run (`nextly migrate`). Plugins can ask core who is shown a suggestion with the SDK's experimental `aiSuggestionsShownTo`, and which ones have nothing left to wait beside with `aiSuggestionsLeftBehind`.
