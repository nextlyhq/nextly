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

A site with one header and footer shows them as the site's own. The builder's Pages panel lists "Site header" and "Site footer", each with its picture and "Used on N pages", and each opens the site's header & footer with that part selected. A page's "Header & footer" menu offers "Site header & footer", "None" and, to someone who may make headers and footers, "Use a different header on this page". That makes the page its own header & footer, named after the page: a copy of the site header with the same footer. It chooses it for the page and opens its header for editing in place. The page's next Save stores the choice, and Undo in its notice takes the choice and the new header & footer back before then. Once a site has two or more, the full list returns, and when it drops back to one the simpler view comes back. A page's unsaved choice now moves it between the "Used on" counts straight away, deleting a header & footer that is being edited ends that editing, and the in-place bar names a header that is not the site's own.
