---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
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
"@nextlyhq/mcp": patch
---

Every change to people, roles, webhooks and the site's settings is now recorded, in the
same transaction as the change.

- The security log records a user added, invited, changed, deactivated or reactivated, an
  invitation taken up, a person editing their own details, and a password set by someone
  else. A row names who acted and whom, and for a change the NAMES of the fields that moved
  (`changed`), never an address or any value. Someone who registers themselves or arrives
  through a login provider is named as who made their account.
- It records a role created, changed or deleted, and one row per save of what a role grants,
  naming every permission it gave and took (`added`, `removed`) and the roles it now
  inherits or no longer does, by slug. A save that changes nothing writes no row. The site's
  own role seeding at start writes none here.
- The activity log records a webhook endpoint created, changed, switched off or on, its
  signing secret rotated or old secrets expired, its missed events resent or declined, and
  deleted. When the site switches off an endpoint that kept failing, the row names the
  System, with how many failures in a row and the last HTTP status; never the address, a
  header or an error's text.
- Each Schema Builder save of a collection, Single or component writes one row naming the
  fields it added, removed and changed, in the transaction that records the save's files.
- Saving the general settings or the sidebar groups records the settings that moved, and a
  plugin's settings saved in the admin are now recorded in the save's own transaction.
- The new kinds are read under People and access, by whoever may read the users list (an
  account's rows) or the roles list (a role's rows); webhook rows by whoever may read
  webhooks, and Schema Builder saves by owners.
