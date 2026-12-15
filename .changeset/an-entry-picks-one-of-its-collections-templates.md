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

A collection drawn through page builder templates can now have more than one template: its default, and named alternates such as "Jobs · Featured". An entry picks its template in its form's Design section, where the template's name becomes a picker listing the default first, then the alternates by name; the site draws the entry with the published template it picked, else with the default. A pick needs only the right to edit the entry. The Collection templates list in the builder lists each collection's alternates after its default and offers "Another template for …", which asks the new template's name; the entry list's Design column names the template an entry picked. Deleting an alternate says first how many entries use it, and those entries are drawn with the default after; a default can't be deleted while its collection has alternates.

Nothing offers an entry a design of its own any more ("Give this post its own design" is gone). An entry's existing own design keeps drawing it, and can still be edited, published and removed; its Design section offers "Make it a template", which turns the design into a named alternate the entry then uses, so the site draws it as before.

Schema: the `templates` collection gains a nullable `alternateOf` field (indexed); its existing unique `collection` field now holds each collection's default, so every existing template is its collection's default with nothing rewritten. A new hidden `template-picks` collection records which alternate each entry picked. Run `nextly migrate:create` and `nextly migrate` after upgrading, as for any schema change; no row is rewritten.

Template actions (experimental, `@nextlyhq/builder/ops` and the composition manifest): `give-entry-design` is removed; `pick-entry-template` and `make-entry-design-a-template` are new, and `delete-template`'s answer says how many entries an alternate drew (`uses`). The entry designs read answers `alternates`, `picks`, `mayPick` and `mayMakeTemplate` in place of `mayGiveDesign`. `pageBuilderContent()` takes an optional `templatePicksCollection`, for a host that renames the plugin's collections.
