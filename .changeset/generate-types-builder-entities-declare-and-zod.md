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

Generated types cover the Visual Schema Builder, follow `typescript.declare`, and write Zod schemas only when asked.

- **Schema Builder entities are typed.** `nextly generate:types` and `nextly build` now read `db.uiSchemaFile` beside the config, so the generated `Config` names every Builder collection, Single and field group, with their fields. A Direct API call naming a Builder slug compiles, such as `findSingle({ slug: "blog" })` for a Builder Single, and an unknown slug is still refused. A code-first entity wins over a Builder one of the same kind and slug, with a warning, as `migrate:create` reads them. `EventName` and `PermissionSlug` name the Builder collections' events and CRUD permissions too, and `build` builds a site whose whole schema is made in the Builder.
- **A Builder relationship is typed as it is read.** A relationship naming its target in `options.target` (the Builder's and the registry's spelling) is typed by that target, and a many-to-many (`relationType: "manyToMany"`) as a list, in the types and in the Zod schemas. An upload naming no target, as the Builder's do, is typed as a media reference. The fields of a group with no name, which only lays them out, are typed and given Zod schemas where the group sits, and Zod schemas carry a field's bounds whether it states them on itself or under `validation`, as Builder fields do.
- **`db:sync --types` writes the same file.** It now writes the types file `generate:types` writes, from the same entities and settings, instead of a file of collections alone that dropped every Single, field group and Builder entity.
- **`typescript.declare` is honoured.** Both commands follow it on every run, so `typescript: { declare: false }` keeps the `declare module "nextly"` block out for good. `--declare` and `--no-declare` win for one run, and `build` takes both flags too. `db:sync --types` follows the setting as well.
- **Zod schemas are opt-in (changed default).** A plain run no longer writes `zod/` under `db.schemasDir`, since nothing in Nextly reads it. Set `typescript: { zod: true }` or pass `--zod` to keep writing it. A folder an earlier version wrote is left as it is, and the run says so: delete it if nothing imports it.
- **Slugs held in a variable:** once types are generated, type the variable as `CollectionSlug` or `SingleSlug` (both exported from `nextly`), not `string`. The Direct API docs show how.
- `generate:types` and `build` now generate from one list of records, so both write the same types file. Before, only `build` read a collection's own `description` and its `dbName`.
