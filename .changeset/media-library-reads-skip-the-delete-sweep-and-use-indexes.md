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
"@nextlyhq/mcp": patch
---

Opening Media, a folder or the counts in Media's sidebar no longer waits while the server finishes deletes whose Undo window has ended: a library read answers with its own statements alone, and starts the backstop sweep in the background, after its answer, at most once a minute per server. Every delete still finishes, by its own timer, by the job queued with it, or by that background sweep for one the job gave up on. The check for items waiting to be deleted now looks up each item's mark by key, and the Unused view's check of user avatars uses a new index on `users.image` (`users_image_idx`; a hash index on PostgreSQL, so an avatar address of any length still saves), so a read costs the same however many deletes are waiting and however many users the site has. `nextly migrate` adds the new index to an existing database; what every read answers is unchanged.
