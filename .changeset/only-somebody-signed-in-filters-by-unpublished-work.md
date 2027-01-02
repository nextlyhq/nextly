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

Where an entry stands in review, whether a change waits on it and which of its languages are marked `stale` are told only to trusted code and to whoever works on the collection: a super-admin, somebody given Admin, Editor, Author or Viewer itself, somebody whose other roles let them do more with it than read it (a role a plugin bases on one of those four among them), and an API key with such a permission. Everybody else is answered as a visitor:

- The list conditions `_pendingChange`, `_stage`, `_changedSinceApproved` and `_strandedStage` need a right to work on the collection. Without one they are refused as a field that does not exist, in lists, counts, groups and writes by query alike: an API key that only reads gets a 400 for them, and a dashboard card that counts by one says it is not available to that account.
- `_translated` with `stale` finds nothing.
- A row, a Single and `GET /workflows/review-state` carry no review state, and their `_translations` mark no language as holding a change or as `stale`.
- The dashboard's Needs attention, Pending edits and Continue where you left off cards leave out what waits there.
- The admin's entry list leaves out the review column and the filters "Stage" and "Changed since approved".

What is given to somebody themselves needs no such right: `_assignedToMe` and `_waitingForMe` are answered to every signed-in person who may read the collection, and keep nothing where nothing is given to them. An API key needs a right to work on the collection for these two as well. `_inRelease` is answered to whoever may read releases and the collection. A visitor is refused all of them as a field that does not exist.

Permissions decide it, not the access rules in code: a rule narrows a permission, so somebody who holds only the read permission sees no review marks, whatever the collection's update rule answers.

A condition a collection's own hook adds is still answered. Server code that names nobody and does not pass `overrideAccess: true` is answered as a visitor: pass it, or name the person the call is for. The same goes for the content client of a job queued without a person: queue it with one, or import `nextly` in the handler and pass `overrideAccess: true`.
