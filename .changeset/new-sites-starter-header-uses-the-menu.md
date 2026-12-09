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

A new site's starter header draws its page links with a Menu, so phones get
a ☰ menu from the first page. Starter headers that already exist don't
change.

- The header a new site starts with still shows the site's name on the left
  and "Contact us" on the right. Between them, its page links are now one
  Menu holding the site's published pages when the starter is created (at
  most five, oldest first), each picked by reference, so a renamed page
  shows its new title and address. On phones the Menu folds into "☰ Menu".
- A page published later isn't added to the Menu by itself, as it was to the
  old list of pages: add it from the Menu's Content › Links.
- A new site with no pages yet gets a Menu with no links. The builder shows
  grey "Page 1", "Page 2" and "Page 3" links tagged "Sample" in its place,
  until its links are first written; the published page shows no menu. A
  Menu emptied after that shows "No links yet · Add link".
- Every starter header already stored, edited or not, stays exactly as it
  is: no migration and no boot step rewrites it. "Create a header" still
  makes the list design.
- `core/menu` gains an optional, `@experimental` `samplesWhenEmpty` prop,
  which the starter sets and the panel doesn't show.
