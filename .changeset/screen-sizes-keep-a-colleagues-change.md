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

Saving the site's screen sizes no longer drops a size someone else added. Settings saved the whole list as you had opened it, so a size, a name or a width saved by someone else meanwhile was undone with nothing said, and removing a size could offer to remove theirs too, with every page's styles for it. A save now changes only what you changed and keeps the rest. Where you both changed the same size, or each gave a size the same width or name, nothing is saved, the message names it, and your changes stay on screen. A page's styles are removed only for a size you removed yourself, and only once the list is saved.

If you call the page builder's `site/breakpoints` route yourself, send the list your change starts from as `base`, as `site/settings` answers it. A list sent without it can only add sizes: one that leaves out or changes a size the site has is now refused with a 400 that names it, where it used to be stored as sent. An editor left open across the upgrade gets the same refusal, and reloading it is enough.
