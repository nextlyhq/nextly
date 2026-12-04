---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/mcp": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

A site that states no screen sizes now has built-in ones, Tablet at 1024px and Mobile at 640px, on the canvas and on its published pages alike. Before, such a site had none: a Menu left at its default showed no "☰" on phones, and a published route stating no sizes also dropped the site's stored tokens and classes. Now both draw at the same sizes, the screen size editor and preview sizes list them, and a site that states its own keeps exactly its own. The built-in sizes are never stored, so nothing is migrated. Removing every screen size is refused with a message, since an empty set would bring the built-in ones back. `@nextlyhq/blocks-engine` exports the set as `BUILT_IN_BREAKPOINTS` with `breakpointsOrBuiltIn`, both `@experimental`.
