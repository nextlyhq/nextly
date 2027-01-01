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

Migrations written on two branches are read as one history once the branches are merged. `nextly migrate:create --name record_merge` works out what both branches make together, so the migration it writes no longer repeats a change one of them already made: it holds only what the merged configuration adds, is often empty, and says `-- Records the merge.` in its header. Where the merged configuration no longer has one branch's change, the record removes it, with consent where that deletes data. `nextly migrate` checks each file against everything applied before it, so a third branch, or a branch named before one the database already has, is no longer refused as drift. A record an earlier release wrote is still accepted.

A merge whose branches change the same thing is refused in more cases, before anything is written: where one drops a table the other changes, where both translate the same field, where the branches were written from different migrations, where SQLite would make a table again without the other branch's column, where one adds a field group under its earlier name while the other moves them all to their current ones, where one moves a field between groups and the other also moves, deletes or retypes it, and where one removes a group, or moves its last translated text out, while the other adds to it. The message names what both change and says to delete one of the migrations.

`nextly migrate:down` leaves the collections, Singles and field groups of every migration still applied registered. Before, where files of two branches stayed applied, it went back to what the newest of them recorded alone, so the other branch's collections were no longer served though their tables were there. A merge record an earlier release wrote is the exception: once it is rolled back, a further `migrate:down` run as a command of its own can still go back to the wrong migration, as before.

A site that runs migrations at start now stops, naming the files and the fix, when its migrations come from merged branches and no migration records the merge. Until now it logged the refusal and started on a database that lacked one branch's change. Run `nextly migrate:create --name record_merge` and commit the file before deploying; `nextly migrate:check` in CI finds a merge that needs it.
