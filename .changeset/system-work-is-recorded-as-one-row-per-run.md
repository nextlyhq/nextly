---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
---

System work is recorded in the activity log as one row per run, no longer left out: a database upgrade (`nextly migrate`, or migrations a start runs), a schema sync (`nextly db:sync`), sample content loaded from the dashboard, the bootstrap seed, and a plugin's start-up writes. Each row names who or what ran it (System, the person, or the plugin), what ran, how long it took, how it ended and what it changed, counted, and no row is written per document. A run whose process dies is recorded as stopped at the next start. The site's own write outside any run is one System row per place per start. Run rows are read by whoever holds `read-settings` and stay off the dashboard's Team activity card.

`seedAll` takes a named options type, `SeedAllOptions` (additive). `ServiceContainer`'s `rolePermissions.addPermissionToRole` now resolves with whether the role gained a grant it did not hold (it resolved with nothing). Code that ignored the result is unaffected. A seed run again over a Super Admin role holding every grant now records nothing.

`@nextlyhq/adapter-drizzle`: `TransactionInFlow` gains an experimental `madeHereUndone()`, which tells whether a write made where it was asked has since been undone by a savepoint's rollback. It is a new required member of an exported `@experimental` interface, so an implementation outside this package must add it. A transaction step can now be marked `flat` (a join that sets no savepoint of its own).
