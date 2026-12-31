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

A webhook delivery's recorded reply and error, and a test send's reply and error, no longer carry the endpoint's stored header values. A receiver that echoes the request back quoted them, and the delivery log (`GET /webhooks/:id/deliveries/:deliveryId`, readable with `read-webhooks`) and the test send returned them, though every read of the endpoint hides them. Each stored value of eight characters or more is now replaced by `<redacted>`, as stored, as it is sent (without leading and trailing spaces and tabs) and as a JSON string spells it. The credentials after an authorization scheme such as `Bearer`, and a `Basic` value's decoded user and password, are replaced where a reply quotes them alone. Replies recorded before this change keep what they hold.
