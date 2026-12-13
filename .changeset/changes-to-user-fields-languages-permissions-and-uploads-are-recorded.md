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

More of the site's changes of state are now recorded, each in the same transaction as the
change, naming who made it and the names of what moved, never a value. A change a person makes
to people, access or files now commits with its row or not at all, on SQLite, PostgreSQL and
MySQL alike: a row the database refuses fails the change. The one exception is a security log
behind the code (`audit_log` missing a column this version writes, before `nextly migrate` has
run): the change commits, the row is lost, and a warning names it, as before. This holds for
the existing user and role rows too, which until now committed the change without its row on
any failure on SQLite and PostgreSQL. On TiDB, which takes no savepoints, the row is written in
the change as it is, and a deadlock or a lock wait the server gave up on fails the change.

- Permissions (security log, People and access): `permission-created`, `permission-updated`
  and `permission-deleted`, for a permission made, changed or deleted through the REST API or
  the Direct API with a user named. Each names the permission by id and slug, and a change the
  details that moved. Read by whoever may read roles, which is the read the permissions list
  asks. The permissions Nextly and your configuration declare write none.
- A login provider unlinked from an account (security log, People and access):
  `identity-unlinked`, with the link's id and the provider's key, never the subject or the
  address. Read by whoever may read users.
- A private file's upload settled by its confirm (security log, Sign-ins and security):
  `file.uploaded`, with the collection, the entry, `outcome` (`ready` or `rejected`) and why
  for a rejection, never the file's name, digest or storage key. Written in the entry write's
  own transaction, and read by whoever may read the entry, as a download's row is. A confirm
  whose entry write fails no longer removes the upload's bytes, and a rejection removes them
  only once the entry reads rejected. Confirms of one upload are settled one at a time, under
  the entry's row lock: the first keeps its copy and settles the entry, and one made at the same
  moment is answered as that one was and keeps nothing, so a confirm that fails never removes
  the copy the file is read from. The sweep of abandoned uploads leaves one a confirm settled.
- The user fields made, changed, deleted or reordered, through REST or the Direct API with a
  user named, and the content languages saved: recorded under the site's settings
  (`area: "user-fields"` and `area: "languages"`), read with `read-settings`. A languages row
  says which change it was (`operation`), the codes it touched (`languages`) and the names of
  the details that moved. A save that moves nothing writes no row.
- A suggested translation dismissed, and a translation kept as it is after its source changed,
  through REST or the Direct API with a user named: a row on the document in the language
  reviewed, naming the field and the review (`translation`: `suggestion-dismissed` or
  `kept-as-is`), read by whoever may read the document. The admin's Activity log words them as
  such, never as a save, and they no longer join a run of saves or count as an entry's latest
  save.
- A permission made at the same moment by two people is answered with the row that won, on
  every dialect, read with a locking read so MySQL sees it too, and a permission's deletion
  locks only its own row. That row is locked before the deletion reads anything else, and a
  role given an existing permission locks it before writing the grant, so a deletion and a grant
  at the same moment never leave a grant of a deleted permission: on MySQL the deletion is
  refused as in use, or the grant finds the permission gone.
- `SuggestionAcceptance` no longer carries `onWritten`; the suggestion is taken out of a save's
  transaction by an internal hook instead. It was marked internal.
