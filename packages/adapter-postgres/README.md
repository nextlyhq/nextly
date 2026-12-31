# @nextlyhq/adapter-postgres

The PostgreSQL database adapter for [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

## Install

```bash
npm install --save-exact @nextlyhq/adapter-postgres@alpha pg
```

Add `pg`, the driver, to your app's dependencies as well. Keep the adapter on the same version as your other Nextly packages. `npx create-nextly-app@alpha` installs both when you choose PostgreSQL.

## Usage

Nextly picks the adapter from your environment, so there is no code to write. In `.env`:

```bash
DB_DIALECT=postgresql
DATABASE_URL=postgresql://user:password@localhost:5432/nextly
```

Nextly connects on its first request. For a script, a background worker or a test, create an adapter yourself:

```ts
import { createPostgresAdapter } from "@nextlyhq/adapter-postgres";

const adapter = createPostgresAdapter({
  url: process.env.DATABASE_URL!,
});

await adapter.connect();
```

## Before you use it

- **PostgreSQL 15 or later.** The adapter refuses an older server when it connects.
- **SSL is off for your own server.** Hosts on Neon and Supabase get SSL by default. Anywhere else, pass `ssl` to the adapter or set it in the URL. Write `sslmode=verify-full` where a provider's string says `sslmode=require`.
- **On Vercel,** the pool defaults to 3 connections. Use your provider's pooled connection string, and install `@vercel/functions` in the app so idle connections close before an instance is suspended.

## Documentation

- [PostgreSQL setup](https://nextlyhq.com/docs/database/postgres): connection strings, pool, SSL, poolers and options
- [Database support](https://nextlyhq.com/docs/database/support): versions and cloud providers
- [Database connections on Vercel](https://nextlyhq.com/docs/guides/deployment#database-connections-on-vercel)

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/adapter-mysql`](https://www.npmjs.com/package/@nextlyhq/adapter-mysql): the MySQL adapter
- [`@nextlyhq/adapter-sqlite`](https://www.npmjs.com/package/@nextlyhq/adapter-sqlite): the SQLite adapter

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
