---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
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
---

Deleted entries now wait in a trash for 30 days instead of being removed at once (experimental).

- **Deleting moves to the trash.** Deleting an entry of any collection, a plugin's included, through any door (REST, the Direct API, a plugin's collection service, a batch) copies everything it stores into one trash record: its own row, its row in each language, its field-group rows, its many-to-many links and the records about it, with who deleted it and when. It is then gone from every list, read, count, search, relation and the public site, exactly as a deleted entry is. Its version history is kept. The site's deleted events still fire at the delete.
- **Restoring.** `nextly.trash.restore({ id })`, `POST /api/trash/restore` and `nextly trash restore <id>` put the entry back under its id, in every language, with its history, as a draft where it had been published. Where another entry has taken a unique value it held (its slug), nothing is written and the value is named; free it on the entry that holds it now, then restore again. A release that would have published the entry no longer does: the restore takes the entry out of it, recorded as the release's own change and named in the answer (`notPutBack.releases`), and a release of that entry alone is cancelled. The site's created event fires, marked `restoredFrom: "trash"` (a new, optional webhook field; a plain create does not carry it), and the in-process `collection.<slug>.created` event is announced as for a create.
- **Emptying.** `nextly.trash.empty()`, `POST /api/trash/empty` and `nextly trash empty` remove entries for good, and a job removes each one 30 days after it was trashed. `nextly.trash.list()`, `GET /api/trash` and `nextly trash list` show what is there, `nextly trash list` 20 at a time with `--after <cursor>` for the next page (`nextly.trash.list()` and `GET /api/trash` are walked by cursor: `meta.nextBefore` is the `before` that reads the next page). `nextly trash restore --dry-run` and `nextly trash empty --dry-run` name what they would do and change nothing, checked exactly as the real run is: the same refusals, and only the entries the real run would remove. `nextly.trash.restore({ describe: true })` and `nextly.trash.empty({ describe: true })` answer the same, writing nothing.
- **The commands act as a person.** `nextly trash list`, `restore` and `empty` run only against a database on your machine (any other is refused with exit code 2 before anything is read), as the person `nextly whoami` names, held to the checks REST makes: `list` shows only the collections whose deleted entries they may read, and `restore` and `empty` without `restore-<collection>` or `empty-<collection>` name the permission, change nothing and end with exit code 2. A refusal from REST or the Direct API names the permission too, in its `data`.
- **Permissions.** Every collection gains `restore-<collection>` and `empty-<collection>` ("Empty trash for …", removing deleted entries for good), granted to the preset roles as deleting is: Admin and Editor hold them, Author and Viewer do not. A person sees only the trashed entries they may read. The trash uses only the ones it made, and a review workflow may no longer name a step `restore` or `empty`. Where a permission of one of those names was made before, by hand through the permissions API or by a workflow's step, it keeps its grants, and restoring or emptying that collection is refused with `TRASH_PERMISSION_HELD_BY_ANOTHER` until a super admin renames it (`PATCH /admin/api/permissions/{id}`) or deletes it (`DELETE /admin/api/permissions/{id}`).
- **Not yet.** A relation set to delete its referring entries with it (`cascade`) still deletes them for good, as before, rather than trashing them too; an entry of a collection renamed since, together with its table, cannot be restored yet; and an entry that was published and held unpublished edits is refused for now (it stays in the trash), until a restore folds those edits in as unpublishing does. All three are being addressed before the next release.
- **Upgrading.** `nextly migrate` creates the `nextly_trash` table. Until it runs, deletes stay permanent, with one warning naming the command. A deleted entry's slug is free for a new entry at once, as before; restoring the old entry afterwards names the slug as taken, and restores once it is freed. The site's encrypted backup carries the trash, so restoring a backup keeps entries that can still be brought back (each is still removed 30 days after it was trashed); an export never carries it.
