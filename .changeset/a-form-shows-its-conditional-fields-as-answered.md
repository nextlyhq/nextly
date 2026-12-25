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
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-ai": patch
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

A form on a page builder page now shows, hides and requires each conditional field as the visitor answers, judged by the same condition rules the server checks a send by. A field whose condition is not met is hidden whole, its label, help and error line too, and never holds the send; one that shows and is required is marked with the star and asks for its answer, a set of checkboxes needing at least one box ticked. Before, every conditional field showed to everyone, so a visitor choosing pickup still saw the shipping fields.

A hidden field's answer is left out of the send, files and consents included, and sent again if the field shows. The server checks only the fields that show, but keeps whatever it is sent, so an answer given before a later answer hid its field is no longer recorded.

Without JavaScript every field still shows, none is required in the browser, and the server alone asks for a required field, only where its condition shows it. A page drawn before this release judges no condition live, as if it had no script.

A condition that reads into an answer by a path (`privacy.agreed`) now reads the field its first part names when deciding which fields show, however the form is sent. A path into a hidden field no longer reads its leftover answer, so a field it decides is hidden or asked for as the visitor saw it.

In `nextly`, `stripHtmlTags` now holds its one helper inside itself, with the same results, so the forms page can carry that very function to read a visitor's text as the server keeps it.
