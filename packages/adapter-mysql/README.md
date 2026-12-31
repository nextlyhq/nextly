# @nextlyhq/adapter-mysql

The MySQL database adapter for [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

## Install

```bash
npm install --save-exact @nextlyhq/adapter-mysql@alpha mysql2
```

Add `mysql2`, the driver, to your app's dependencies as well. Keep the adapter on the same version as your other Nextly packages. `npx create-nextly-app@alpha` installs both when you choose MySQL.

## Usage

Nextly picks the adapter from your environment, so there is no code to write. In `.env`:

```bash
DB_DIALECT=mysql
DATABASE_URL=mysql://user:password@localhost:3306/nextly
```

Nextly connects on its first request. For a script, a background worker or a test, create an adapter yourself:

```ts
import { createMySqlAdapter } from "@nextlyhq/adapter-mysql";

const adapter = createMySqlAdapter({
  url: process.env.DATABASE_URL!,
});

await adapter.connect();
```

## Before you use it

- **MySQL 8.0 or later.** The adapter refuses an older MySQL when it connects. MariaDB, TiDB, Aurora MySQL, PlanetScale and Vitess connect with a warning and are best effort: Nextly is tested against MySQL 8 only.
- **Some PostgreSQL features are emulated.** `RETURNING` and `ILIKE` are rewritten, JSON is stored as `JSON` rather than JSONB, a transaction opened inside another joins it with no savepoint of its own, and `upsert` accepts only a table whose conflict columns are its one unique key.
- **Transactions read committed data**, as on PostgreSQL: each one the adapter opens runs at READ COMMITTED unless you pass `transactionIsolation: "repeatable read"`. On a server whose binary log is statement-based it keeps REPEATABLE READ instead, and where the server's sessions start with autocommit off it sets no level, so transactions run at the session's own. The adapter does not log that itself: read the level and the warning from `adapter.getCapabilities().transactionIsolation` once connected. Nextly prints the warning for the adapters it uses.
- **SSL is off unless you pass `ssl`** to the adapter.
- **On Vercel,** the pool defaults to 3 connections. Install `@vercel/functions` in the app so idle connections close before an instance is suspended.

## Documentation

- [MySQL setup](https://nextlyhq.com/docs/database/mysql): connection strings, charset, pool, SSL and the differences from PostgreSQL
- [Database support](https://nextlyhq.com/docs/database/support): versions and MySQL-compatible variants
- [Database connections on Vercel](https://nextlyhq.com/docs/guides/deployment#database-connections-on-vercel)

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/adapter-postgres`](https://www.npmjs.com/package/@nextlyhq/adapter-postgres): the PostgreSQL adapter
- [`@nextlyhq/adapter-sqlite`](https://www.npmjs.com/package/@nextlyhq/adapter-sqlite): the SQLite adapter

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
