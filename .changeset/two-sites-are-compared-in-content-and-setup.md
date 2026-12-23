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
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-ai": patch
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

`nextly data diff --from <site> --to <site>` shows what content differs between two saved sites: per collection and Single, the count on each side and the entries added, changed and missing, with each site's schema version, as text, `--json`, or `--format markdown` for a pull request. Each site sends only hashes of the values the person may read there, so a field they may not read is never compared or shown. `nextly sites diff <site> <site>` lines up how two sites are set up (versions, plugins, roles, email and webhook setup, storage kind, changed safety defaults), never showing a secret, and warns when both keep their media in the same storage folder. Both only read and need no approval, for a person or an agent. Each site answers through two new reads, `nextly data summary` and `nextly sites describe`, which need this release on the site.
