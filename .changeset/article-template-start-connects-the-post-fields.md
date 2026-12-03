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

A collection template created from "Article" now opens with a ready layout in the site's own design: the date, connected to the collection's first date field; a heading, connected to its title field; an image, connected to its first image field; and the body, an Entry content block for a Page Builder field and a Rich text block connected to a rich-text field. A part whose field the collection lacks is left out. Where a collection has both kinds of body, each is shown only for the entries that use it: on the condition the field is shown on in the admin, or else where it has content. The layout is copied once, so the template is then the author's own. The `create-template` action's answer gains `connects` (`@experimental`), the parts the collection's Article start connects, and the "Design how each post looks" dialog names only those in its Article line and picture.
