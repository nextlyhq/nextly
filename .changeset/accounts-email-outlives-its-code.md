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

Accounts: a confirmation email no longer disappears when the job queue runs late. An email that waited longer than its code lasts (10 minutes by default) now goes out with its link, which still works, and says nothing of a code; before, nothing was sent and the job showed as succeeded. The same goes for confirming a new address. When the link itself has expired, the job shows as failed with `ACCOUNTS_EMAIL_LINK_EXPIRED`, for password resets and invitations too.

These late emails have two templates of their own: "Verify an address, sent after its code expired" and "Confirm a new address, sent after its code expired". If you translated or branded the first email of either, edit its second one too: it doesn't take the first one's wording, sender, reply-to, email provider or chosen layout. Switching the first one off switches its second one off too. Run the job queue at least every 5 minutes, so visitors get their code.

Email: a template that Nextly or a running plugin ships now sends before its first start has stored it, or where the database takes no writes, instead of failing as not found. A plugin can mark a template as sent in place of another of its own with `sentInPlaceOf` (experimental), so it is off whenever that one is.

Jobs: a handler can throw the new `UnrecoverableJobError` (experimental) with a code to end its job as failed at once, without spending its retries.
