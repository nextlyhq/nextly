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

In the page builder, "Load current version" now loads it. When your save was refused because someone else had changed the page, choosing it closed the message but left your own layout on the canvas, and your next save then replaced their work without asking. The canvas now shows their version, and your edits are kept in a recovery point you can restore.

A save from the page builder can also no longer go over someone else's newer layout because the page was read again in the background, after a deploy or a lost connection for example. It is refused, and you choose what to do. The same holds for components, sections, templates and Singles edited in the builder, for Publish, and after you leave the builder for the form.

You can now also be asked about a change of your own. If a plugin's panel changes the very field you are editing, your next save is refused rather than going over it, and the message says it may have been you, from another tab or another action on the page.
