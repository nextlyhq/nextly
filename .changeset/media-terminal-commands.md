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

The media library can be listed, read, uploaded to and deleted from the terminal: `nextly media list`, `nextly media get <id>`, `nextly media upload <file>` with its folder, alt text, caption and tags, and `nextly media delete <id>`, each run as the person the command line acts as and held to their media permissions. An upload is a draft, and runs only on this machine; a delete removes the item and its files for good, so it runs against a database on this machine, and a staging or live site refuses it (`SAFETY_COPY_NOT_AVAILABLE`): there, removing for good needs a safety copy first, which this version can't take. `--dry-run` shows what an upload or a delete would do without doing it. The Direct API's `media.upload` also takes `caption` and `tags`, stored with the file in the same write, and its `media.delete` takes `durable: true` (experimental), which `nextly media delete` uses: a file storage can't remove now is kept on record and tried again until it is gone.
