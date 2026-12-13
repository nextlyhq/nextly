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

A webhook's address is now stored encrypted with NEXTLY_SECRET, since many addresses carry the receiver's key (Slack, Discord and Zapier links do), and it is never read back: the API, the admin, alerts, emails, logs and delivery history name it by its start (scheme, host and at most the first word of its path), which reads now return as `urlPrefix` in place of `url`. To change an address, send or enter a new one; the old one is replaced whole, and the admin's edit form starts the address field empty, with the saved address's start shown beside it. A refused address is logged by its host alone, and a transport error or receiver reply that quotes the address is recorded with the host in its place. `nextly migrate` encrypts the addresses saved before this release and refuses, naming NEXTLY_SECRET, when it is not set where the command runs. A delivery or test send to an address encrypted with a different NEXTLY_SECRET fails for good and says the address could not be read, and replacing the address fixes it.
