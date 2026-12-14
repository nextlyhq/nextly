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

A site's data can now be written as one portable `.nextly` file and read back (experimental, inside `nextly`; nothing calls it yet: `nextly data export` and the import that read and write these files come later). The file is a tar stream with its manifest first: the format version, which Nextly made it, from which database and site, the languages, the plugins and the ones whose data it does not include, the options used, counts, and the SHA-256 of every part. Then the schema, the settings that move with content (plugins' settings included, apart from those a plugin declared secret; a site's own settings, such as its address, never leave in an export), every entry one per line with every language, its status, dates and author, every Single, version history when asked, media folders and records, each media file once by the SHA-256 of its bytes (or records only, when files are left out), and each plugin's own tables through its archive hook. Values leave only when their label lets them, so no password, key, token or webhook address is ever in an export, nor a password inside a field's default value or inside a stored version or pending change of a field that is a password now; columns plugins add to media are not carried yet, and the result names them; read as a person, a file holds only what that person may read, pending changes and history included, and no settings, whose read rules their labels do not carry. Reading a file checks every part against the manifest, refuses anything it does not list, and holds the media files to exactly those the records name, and an archive made by an earlier format version is brought up to this one step by step. Media records with no fingerprint yet get one when an archive reads their file. The format's JSON Schemas are published under `docs/data/archive-format/`, and `pnpm check:archive-schemas` keeps them equal to the schemas the code checks files against. `nextly` gains a dependency on `tar-stream`.
