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

`nextly approvals list`, `nextly approvals get <id>` and `nextly approvals reject <id>` read and take back your own approval requests on a live site, through its command door (`--site <name>`), and agents see them in the operation list as `approvals.list`, `approvals.get` and `approvals.reject`.

- **Whose requests**: those made through your command-line sign-in and the agent passes made from it, and no others. A request made through another person's sign-in, or another of your own sign-ins, reads as one that does not exist, whatever you may do on the site. Each request reads exactly as `GET /api/command/approvals/<id>` answers it: its state, summary, approval page link and result, never the inputs it holds.
- **`approvals list`** answers `{ items, meta }`, newest first, with `--limit` (up to 50) and `--after <cursor>` for the next page, and the true total.
- **`approvals reject`** takes back a request that still waits, so it never runs. A request already approved, refused, run, withdrawn or expired is refused as a conflict naming its state, and nothing changes. `--dry-run` shows what it would do.
- **Refused without a sign-in**: an API key makes no approval request, so a call with one is refused with the new code `APPROVAL_REQUESTS_NEED_SIGN_IN` (exit 2) rather than answered with an empty list. On this machine the commands are refused naming `--site`.
- A request that can no longer be withdrawn now names its state as you read it everywhere else: a request that is running reads as "approved", and one past its hour as "expired".

**For operation authors (compatibility):** the operation definition gains a permission kind, `own-approval-requests`, and `OperationContext.approvals`, both `@experimental`. Only core's own `approvals.` operations may declare the kind; a plugin operation that declares it is refused when the operation list is assembled.
