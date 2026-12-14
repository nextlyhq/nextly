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

Giving or taking a role, deleting a user, and creating, changing or revoking an API key are now recorded in the security log (`audit_log`), in the same transaction as the change: a change that rolls back leaves no row. A role row (`role-assigned`, `role-revoked`) names who made the change, the person, the role by id and slug, and the expiry where one is set; a key acting is named by its maker, with the key's id. Replacing a user's roles from the user form or `nextly.users.update` writes one row for each role given or taken, and none when the set is unchanged. A `user-deleted` row names who deleted the account and the deleted account's id, and is written after the person's details are erased, so it names no one. An API key row (`api-key-created`, `api-key-updated`, `api-key-revoked`) names who did it and the key's id, name, access and expiry, and never any part of the key, its hash or its prefix; a change names the fields it set, never a description's text, and a key is recorded as revoked once, by the revocation that turned it off. `nextly.apiKeys.create`, `.update` and `.revoke`, `nextly.users.update` and `nextly.users.delete` name who the call is authorized as: its own `user`, or else the instance's default `user`, never the key's owner; called with a key scope in `actor`, they name the key, as the REST routes do. These rows are kept for the security log's retention window (180 days by default). Changes made by trusted server code with no user (a seed, the CLI, the Direct API without `user`) are recorded as made by the system.

The security log's writer takes the change's transaction as an option (`write(event, { tx })`), so a row joins the change it records whoever the actor is. A row written without one is written as before. A row that cannot be stored, as on a database whose security log is behind the code, never fails the change it joined: the change commits without its row on every dialect. A failure that ends the change's transaction itself, such as a MySQL deadlock, fails the change rather than let it report success.
