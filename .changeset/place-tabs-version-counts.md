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
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/mcp": patch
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

A document editor's place tabs are shown again on a past version, each with
its own count of what changed.

The tabs were withheld on a past version because a plugin's tab reads the live
form. Each tab is now told which of the two it holds: on the live document,
the form's control as before; on a past version, a read-only view of that
version's values with every write held and no control, so a tab neither reads
nor offers actions on the live document. This changes what a plugin's tab is
handed, so plugins written against the old shape need to tell the two apart by
`"pastVersion" in props`.

Each tab also carries its own count of the fields it takes over that the
version changed, against the comparison the "Compared with" picker chose — the
content tab counting what changed outside the tabs' fields. A tab that edits
no field of the document shows no count.
