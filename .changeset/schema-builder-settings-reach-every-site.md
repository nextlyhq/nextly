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

Settings chosen in the Schema Builder reach every database the project is deployed to. The icon, menu group, order or stored hooks could be missing from `ui-schema.json` although the migration had them. `nextly migrate` then stopped with "settings changed with no migration", and a migration written from that file cleared them on the live site.

**Projects with such a file work after the update, with no command to run.** A setting the newest migration records and the file doesn't mention is kept, and the migrate commands print a line naming it. To clear one, write its empty value into the file, such as `"icon": ""`.

If a migration already cleared an icon, choose it again in the Schema Builder, save, commit and deploy. A menu group, order, "hidden" or title field comes back when you put it into the entity's `admin` in `ui-schema.json` and run `nextly migrate:create`.

The first `nextly migrate` of a project with a field group from the Schema Builder no longer asks for consent to delete data.

A field group's category now reaches the deployed site, with the field group's next save.

Renaming a field in the Schema Builder takes the title field and the list columns along, and removing one lets it go from both.

A collection, Single or field group without an icon stays without one after a save in the Schema Builder. Until now a save of its fields stored the icon that was only shown in its place.

Setting a collection's number of kept versions back to the default now reaches the deployed site. If yours still keeps the earlier number, the next change you save in the collection's settings corrects it.

**For API calls:** an update of a Single or a field group changes only the `admin` settings it sends. To clear one, send its empty value: `""`, or `false` for `hidden`. An update that sends `versions` without `versionsMaxPerDoc` leaves the limit as it is; send `null` for the default.
