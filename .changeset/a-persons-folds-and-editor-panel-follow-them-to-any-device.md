---
"nextly": patch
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
"@nextlyhq/mcp": patch
---

The Content panel's folds follow the person to any device. Folding or opening a group or a heading is kept for them on the server, and drawn folded from the first paint wherever they next sign in. The list, Single or View they last open from the panel is kept for them too, for a later release to open.

On an entry or Single editor, the panel toggle at the left of the top bar folds the Content panel away, so the fields get its width, and the choice is kept for every editor. A collection whose plugin starts its document screens with the panel folded keeps that behaviour.

New route: `GET` and `PATCH /admin/api/me/preferences`, for the signed-in person only; an API key is refused. A person keeps about a dozen folds that differ from their default; folding past that lets go of the oldest, whose heading returns to how it starts. No migration: the values are rows of the existing dashboard preferences table.

Folds the admin kept on a device before this release are not carried over: the next fold is kept on the server.
