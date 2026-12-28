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

You and your coding tool can now ask what a collection or a Single is made of (experimental). `nextly posts describe`, or `nextly content describe --collection posts`, shows each field's name, type and label, whether it is required, a list, translated or Markdown, its choices, what it links to, and whether `nextly posts list` can filter and sort by it for you; also whether a change stays a draft until it is published, and the content's languages. `nextly posts describe seo` shows what is inside one field. For a coding tool started with `nextly mcp` the same is the tool `describe_collection`, on your machine and on a saved site at every AI access level but Off.

It shows only fields you may read on every entry. Hidden fields and passwords are shown to nobody, a field whose rule refuses you or depends on the entry is left out, for an owner too, and so is a label, a help text or a choice that names such a field or a collection you may not read. Every answer says that something may be missing, and none says whether it is. From server code, `nextly.fields.describe({ collection, user })` gives the same for the person or the API key it names, and `overrideAccess` changes nothing there.

An answer of an MCP tool that is too long to be written out beside its data is now sent as data alone instead of being refused, so one entry of up to about 45,000 characters can be read whole. `describe` is now one of the verbs Nextly keeps for the commands of every collection, so a plugin can't add a command such as `nextly posts describe` of its own.
