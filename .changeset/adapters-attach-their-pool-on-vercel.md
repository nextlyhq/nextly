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

The PostgreSQL and MySQL adapters now attach their pool on Vercel in an app that is not wrapped in `withNextly`. Their import of `@vercel/functions` carried `webpackIgnore` and `turbopackIgnore` comments, and Turbopack, the default `next build` bundler since Next.js 16, honours those comments when it traces a server external package. So `@vercel/functions` was left out of every deployed function, the adapter logged "Running on Vercel without @vercel/functions", and `attachDatabasePool` never ran, even with the package installed. An app wrapped in `withNextly` was spared only because it copied the whole package into every function. The import is now a plain one that the build traces. An app without `@vercel/functions` still builds, and the adapter warns once at connect as before.

`withNextly` no longer adds `./node_modules/@vercel/functions/**/*` to every function's `outputFileTracingIncludes`. That glob copied the whole package into each function and did nothing for an app not wrapped in `withNextly`. The adapters' own traced import now ships just the files they load.

The admin loads less code on every page. The version comparison's address handling and the held-site banner's view and wording were part of the shell every admin page loads; they now load only with the history panel, and only once a site is held.
