# @nextlyhq/adapter-drizzle

Shared Drizzle ORM code behind the database adapters of [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

## Install

You rarely install this package yourself. It comes with `nextly` and with each database adapter, so install the adapter for your database instead:

```bash
npm install --save-exact @nextlyhq/adapter-postgres@alpha pg
```

Install `@nextlyhq/adapter-drizzle` directly only to import its types and helpers, or to build an adapter of your own. Keep it on the same version as your other Nextly packages:

```bash
npm install --save-exact @nextlyhq/adapter-drizzle@alpha
```

## Usage

An adapter of your own that runs on SQLite must register one SQL function on every connection it opens. Case-insensitive matches (`contains`, `ICONTAINS`, `ILIKE`) call `nextly_fold_case` on SQLite, because SQLite's own `lower()` folds ASCII letters only. The official SQLite adapter registers it for you.

```ts
import { registerSqliteFoldCase } from "@nextlyhq/adapter-drizzle/text-match";
import Database from "better-sqlite3";

const db = new Database("app.db");
registerSqliteFoldCase(db); // a better-sqlite3 Database, or anything with the same `function` method
```

Register it before Nextly's statements run on the connection. Without it, those statements fail with `no such function: nextly_fold_case` rather than matching fewer rows than the other databases do.

## Documentation

- [Database overview](https://nextlyhq.com/docs/database): choosing an adapter and how the dialects differ
- [Database support](https://nextlyhq.com/docs/database/support): versions, and catching the version error from `@nextlyhq/adapter-drizzle/version-check`

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/adapter-postgres`](https://www.npmjs.com/package/@nextlyhq/adapter-postgres): the PostgreSQL adapter
- [`@nextlyhq/adapter-mysql`](https://www.npmjs.com/package/@nextlyhq/adapter-mysql): the MySQL adapter
- [`@nextlyhq/adapter-sqlite`](https://www.npmjs.com/package/@nextlyhq/adapter-sqlite): the SQLite adapter. SQLite works on your own computer and on a single server. On Vercel and similar hosts, use PostgreSQL or MySQL.

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
