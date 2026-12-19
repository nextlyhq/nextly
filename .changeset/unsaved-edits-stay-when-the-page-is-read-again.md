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

What you typed and have not saved now stays on screen when the editor reads the document again and finds someone else's newer version, after a lost connection or a change elsewhere on the site for example. Before, that read replaced your unsaved edits with nothing said: a title you were typing became the one a program had just stored. Now the editor says the document changed, names who changed it once it knows, and lets you load the current version (your edits are kept in a recovery point, where the document keeps them) or keep editing. Your next save is then refused and asks you, rather than going over their change. With nothing unsaved, the newer version still loads at once.

This holds for entries and Singles, in the form and in the page builder. The message also says when the change took a published document down, and when the change may have been your own, from another tab or another action on the document. It no longer names you for a version you have just restored.

While the editor asks, "Schedule…" and the other ways to publish on the menu wait for your answer, since a schedule ships whatever is stored when it runs. Its note that unsaved changes aren't included now also shows for Singles and for edits made only in the page builder.

When the document is deleted, or your access ends, while you have unsaved edits, the page says up to when they are kept as a recovery point, or that they weren't. The editor also shows the time of the last recovery point, which it could not read before.

Edits kept by "Load current version" are now always offered with the warning that they began from an older version, whoever made the newer one: a colleague, an API key, a plugin, a release, or you in another window. In the page builder that warning could be missing.

When "Choose what to publish…" or discarding a draft is refused because the document changed, the message now says nothing was published or discarded, instead of saying that the current version is on screen.
