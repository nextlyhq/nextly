# @nextlyhq/adapter-sqlite

SQLite database adapter for Nextly. Built on `better-sqlite3` for synchronous file-based persistence.

<p align="center">
  <a href="https://www.npmjs.com/package/@nextlyhq/adapter-sqlite"><img alt="npm" src="https://img.shields.io/npm/v/@nextlyhq/adapter-sqlite?style=flat-square&label=npm&color=cb3837" /></a>
  <a href="https://github.com/nextlyhq/nextly/blob/main/LICENSE.md"><img alt="License" src="https://img.shields.io/github/license/nextlyhq/nextly?style=flat-square&color=blue" /></a>
  <a href="https://nextlyhq.com/docs"><img alt="Status" src="https://img.shields.io/badge/status-alpha-orange?style=flat-square" /></a>
</p>

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

> [!NOTE]
> **SQLite is great on your own machine and on a single server; on Vercel, choose PostgreSQL.** It is single-writer, file-based, has no SSL, and emulates several features (see [Dialect notes](#dialect-notes) below). On Vercel and other serverless hosts a function's disk does not last, so use [`@nextlyhq/adapter-postgres`](../adapter-postgres) there, and wherever several servers share one database.

## What it is

The SQLite adapter for Nextly. The database is one file beside your app, so it needs no server and starts with the project.

For Vercel, for several servers sharing one database, or for the full feature set, use [`@nextlyhq/adapter-postgres`](../adapter-postgres). PostgreSQL has the full feature set Nextly is designed around; SQLite emulates a subset.

## Installation

```bash
pnpm add @nextlyhq/adapter-sqlite better-sqlite3
```

## Quick usage

Nextly selects the adapter from your `.env` file. Install the package and set:

```bash
DB_DIALECT=sqlite
DATABASE_URL=file:./data/nextly.db
```

The path can be relative (resolved against the project root) or absolute. The directory must exist.

## Required environment variables

| Variable       | Required?   | Default                  | Notes                                          |
| -------------- | ----------- | ------------------------ | ---------------------------------------------- |
| `DATABASE_URL` | yes         | (none)                   | `file:./path/to/db.sqlite` or absolute path.   |
| `DB_DIALECT`   | recommended | (auto-detected from URL) | Set explicitly to silence the warning at boot. |

## Programmatic usage (advanced)

For test harnesses or scripts:

```ts
import { createSqliteAdapter } from "@nextlyhq/adapter-sqlite";

const adapter = createSqliteAdapter({
  url: process.env.DATABASE_URL!,
});

await adapter.connect();
```

Most users do not need this.

## Supported SQLite versions

- SQLite 3.38 or newer required (bundled with `better-sqlite3`)

## Dialect notes

- **Single writer.** SQLite serializes writes; concurrent transactions queue. It suits one app on one server; many writers at once wait their turn.
- **No SSL or TLS.** Not applicable to a local file.
- **Limited types.** No native arrays, no JSONB; JSON is stored as TEXT. ILIKE and case-insensitive `contains` fold both sides with `nextly_fold_case()`, a Unicode case fold the adapter registers on every connection it opens (SQLite's own `LOWER()` folds ASCII letters only), then compare with `LIKE`.
- **Savepoints.** Supported.
- **`RETURNING` clause.** Supported (SQLite 3.35+).

## Main exports

- `SqliteAdapter`: the adapter class
- `createSqliteAdapter`: factory for programmatic use
- `isSqliteAdapter`: type guard
- Type exports: `SqliteAdapterConfig`

## Compatibility

| Tool             | Version                                |
| ---------------- | -------------------------------------- |
| Node.js          | `^22.22.2 \|\| ^24.15.0 \|\| >=26.0.0` |
| `better-sqlite3` | 11+                                    |
| `nextly`         | 0.0.x                                  |

## Documentation

- [**SQLite adapter docs**](https://nextlyhq.com/docs/database/sqlite)
- [**Database support and version policy**](https://nextlyhq.com/docs/database/support)

## Related packages

- [`@nextlyhq/adapter-postgres`](../adapter-postgres): recommended for production
- [`@nextlyhq/adapter-mysql`](../adapter-mysql)

## License

[MIT](../../LICENSE.md)
