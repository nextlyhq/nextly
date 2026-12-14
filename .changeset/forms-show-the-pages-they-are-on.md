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

**Forms show the pages they are on.** With the page builder installed, the form editor's bar says **Used on N pages** and opens the list of them (each page's title, published or draft, a link to open it; a page you may not open is counted, never named). A form inside a component a header & footer set uses is listed with the set, apart from the pages ("Used on 2 pages + header & footer"), marked when the set is the site default. The Forms list gets a **Pages** column with each form's count, "—" for none, and "+ header & footer" where a set places it. Before you delete a form that is on pages, or move a live one to Draft or Closed, the question names the pages (up to five, then "and N more") and says what they will show; it never stops you. While the page builder is still recording a site's older pages, counts read "at least N".

The page builder records which pages place each provider's form in a new usage index, `page_builder__form_usage`, kept by the same save hook, rebuild and backfill as its class, component and variable indexes; the backfill fills it for existing pages on its own. Run `nextly migrate:create` and `nextly migrate` (or `nextly db:sync` in development) to create the table.

For plugin authors: the page builder's `forms` service gains `placementsOf(provider, ref, { access })` and `countPlacements(provider, refs)` (experimental), with the `FormPlacement`, `FormLayoutPlacement`, `FormPlacements` and `FormPlacementCount` types in `@nextlyhq/plugin-sdk/blocks`.
