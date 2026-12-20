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

A Single keeps the texts its editor may see but not change. With an `update` rule and no `read` rule on a translated text inside a group or a list, a save by somebody the rule refuses emptied that text in the language being saved, without a word, even if they had only changed the title. On a Single with drafts the change waited with the text empty, and its publish was refused.

An edit that somebody who may change the text has waiting also stays, when somebody who may not saves something else in the same change. A list's row they took out stays out, and one they added or moved stays as they left it. Not yet for a list of field groups placed directly on the Single.

Where a text was emptied, open the history, restore a version saved before, and publish it. A change that already waits with the text empty keeps it empty: discard the draft, or have somebody who may change the text type it in again before they publish.
