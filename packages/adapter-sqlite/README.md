# @nextlyhq/adapter-sqlite

The SQLite database adapter for [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

SQLite works on your own computer and on a single server. On Vercel and similar hosts, use PostgreSQL or MySQL. The database is one file beside your app, so it needs no database server.

## Install

```bash
npm install --save-exact @nextlyhq/adapter-sqlite@alpha better-sqlite3
```

Add `better-sqlite3`, the driver, to your app's dependencies as well. Keep the adapter on the same version as your other Nextly packages. `npx create-nextly-app@alpha` starts a project on this adapter by default.

## Usage

Nextly picks the adapter from your environment, so there is no code to write. In `.env`:

```bash
DB_DIALECT=sqlite
DATABASE_URL=file:./data/nextly.db
```

A relative path is read from the folder the app runs in. The adapter creates the file, and its folder, if they do not exist. For a script or a test, create an adapter yourself:

```ts
import { createSqliteAdapter } from "@nextlyhq/adapter-sqlite";

const adapter = createSqliteAdapter({
  url: process.env.DATABASE_URL!,
});

await adapter.connect();
```

## Before you use it

- **On pnpm 10 or later, allow `better-sqlite3` to run its build script.** Without it the driver has no compiled binding and the app fails at boot. The [installation guide](https://nextlyhq.com/docs/getting-started/installation#1-install-packages) shows the setting.
- **One writer at a time.** Writes take turns on the file. Keep the file on a local disk: a network share can corrupt it.
- **Set `DATABASE_URL`.** The `nextly migrate` and `nextly db:sync` commands refuse to run without it.
- **WAL mode is on by default,** so the file has two companions, `<name>.db-wal` and `<name>.db-shm`. Don't delete them while the app runs.

## Documentation

- [SQLite setup](https://nextlyhq.com/docs/database/sqlite): file paths, options, WAL mode and limitations
- [Database support](https://nextlyhq.com/docs/database/support): SQLite 3.38 or later, bundled with `better-sqlite3`

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/adapter-postgres`](https://www.npmjs.com/package/@nextlyhq/adapter-postgres): the PostgreSQL adapter
- [`@nextlyhq/adapter-mysql`](https://www.npmjs.com/package/@nextlyhq/adapter-mysql): the MySQL adapter

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
