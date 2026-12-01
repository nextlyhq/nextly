---
"nextly": patch
"@nextlyhq/mcp": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
---

The strip at the top of Releases now says, for each stopped or overdue
release it names, when it was due and why it needs attention: how many
of its documents need a fix, that nothing stops it any longer, or that
it missed its time. Its times read on the page's chosen time zone, as
the list does. An overdue release's own page now says it missed its
time and what can be done, as a stopped one says it stopped. A
single-document release's page draws the same "Single document" mark
as every list of releases.

A release the server stops before its time now reads "Due …" rather
than "Was due …" on the board, in the strip and on its page. In the
Releases list, the "needs a fix" count is drawn in the text red, which
meets 4.5:1, and each tab's visible words are part of its spoken name.
