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

A run that needs the approval page is now held as an approval request on the site instead of being refused. When an agent pass or your own command-line sign-in asks the command door for a critical run on the live site, the door answers `202` with the request (`approval: { id, link, expiresAt, state: "waiting" }`, exit code 5 in the command line), and nothing else changes yet.

- **The request** holds exactly what would run: the operation, the input as it was sent, and the plan's fingerprint, with a one-line summary ("Publish 3 posts, delete 1 post"), who asked, through which door, and for whom. Asking again for the same plan finds the request that waits. It waits one hour.
- **Your Inbox** gets an "Approval waiting" item, linked to the approval page, taken away once the request is decided, withdrawn or expired.
- **Once approved**, the site runs it itself, once, as the caller who asked, bound to the approved plan: a second approval changes nothing, and a target edited since ends the request "out of date" without running it. A plan of more than five operations runs as a background job. The result is kept on the request, and its inputs are cleared once it ends.
- **The caller still has to stand**: a pass revoked, a sign-in signed out or a person deactivated since the request was made fails it before anything runs. A pass that only reached its natural four-hour end still runs.
- **Your own requests** can be listed, read and withdrawn through the command door: `GET /api/command/approvals`, `GET /api/command/approvals/<id>` and `POST /api/command/approvals/<id>/withdraw`, for the sign-in that asked and the agent passes made from it.

**For plugin authors (compatibility):** an operation plan's summary unit now has two forms, `{ one, other }` (for example `{ one: "post", other: "posts" }`), so a request can say "Delete 1 post" and "Delete 4 posts". A plugin operation whose `plan` returns `summary.unit` as a single string, such as `"posts"`, is now refused as a malformed plan, also from an already-built plugin. To migrate, return `unit: { one: "post", other: "posts" }`; a collection's `labels.singular` and `labels.plural` are the usual source. The plugin operation definition is `@experimental`.

The approval page itself, where a person approves or refuses, comes in a later release; until then a held request waits until it expires or is withdrawn. Run `nextly migrate` to add the new `nextly_approval_requests` table.
