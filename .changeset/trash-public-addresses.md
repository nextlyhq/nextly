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

An entry a delete takes with a trashed one, through a relation that deletes its entries with their target, now gives up its public address when it is deleted, so another page can take that address at once. Before, the address stayed claimed by the deleted entry, and a new page there was refused as "already the address of another page".

A restore now claims the addresses of the entry and of every entry put back with it again. Where another page took one of them while they were in the trash, the restore is refused with nothing put back, and the message names the address. It names the page holding it only to a caller who may read every entry of that page's collection, and an entry deleted together with the restored one only where the caller may read that collection's deleted entries. Change that page's address, then restore again. A site with no plugin keeping a record of addresses does no new work.
