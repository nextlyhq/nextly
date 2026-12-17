# nextly

Nextly is an open-source Next.js CMS with a visual page builder. It runs inside your Next.js app, keeps content in your own database, and is MIT licensed and in alpha.

This is the core package: the CMS runtime, the Direct API and REST API, roles and permissions, hooks and the plugin system. The admin is [`@nextlyhq/admin`](https://www.npmjs.com/package/@nextlyhq/admin). The visual page builder, SEO and Form Builder are official plugins.

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

## Quick start

One command creates a project with the admin and a database:

```bash
npx create-nextly-app@alpha my-app
```

Its default start adds the page builder, SEO and Form Builder plugins. Then `cd my-app && npm run dev`, open `http://localhost:3000/admin/setup` and create the first admin.

## Install

To add Nextly to an existing Next.js app instead:

```bash
# Runtime, admin and the admin's peer dependencies
npm install --save-exact nextly@alpha @nextlyhq/admin@alpha @nextlyhq/ui@alpha @tanstack/react-query lucide-react
# Loads nextly.config.ts for the CLI and the dev server
npm install --save-dev esbuild

# Plus one database adapter and its driver
npm install --save-exact @nextlyhq/adapter-postgres@alpha pg            # PostgreSQL
npm install --save-exact @nextlyhq/adapter-mysql@alpha mysql2           # MySQL
npm install --save-exact @nextlyhq/adapter-sqlite@alpha better-sqlite3  # SQLite
```

SQLite works on your own computer and on a single server. On Vercel and similar hosts, use PostgreSQL or MySQL.

The [installation guide](https://nextlyhq.com/docs/getting-started/installation) covers the rest: the admin routes, environment variables and the first migration.

## Usage

Define a `posts` collection in `nextly.config.ts`:

```ts
import { defineConfig } from "nextly/config";
import { defineCollection, text, richText } from "nextly";

const Posts = defineCollection({
  slug: "posts",
  fields: [text({ name: "title", required: true }), richText({ name: "body" })],
  // Visitors may read posts, so a page can show them without a signed-in user.
  access: { read: true },
});

export default defineConfig({
  collections: [Posts],
});
```

Set `DATABASE_URL` in `.env`. Nextly picks the database from the URL, or from `DB_DIALECT`. Editors then manage posts in the admin.

Read the collection from a Server Component or route handler via the Direct API:

```ts
// app/api/posts/route.ts
import { getNextly } from "nextly";
import nextlyConfig from "@nextly-config";

export async function GET() {
  const nextly = await getNextly({ config: nextlyConfig });
  const result = await nextly.find({ collection: "posts", limit: 10 });
  return Response.json(result);
}
```

`@nextly-config` is a path alias to your `nextly.config.ts`. `create-nextly-app` and the manual setup in the docs add it.

## What's in the core

- Create content types in code or in the admin. Both ways feed the same Nextly runtime, admin and APIs.
- Read content straight from your database in your page code (the Direct API), or over REST.
- `nextly generate:types` writes types for your collections, Singles and field groups, so a Direct API call is type-checked.
- Role-based permissions for each collection and action, plus field-level read and write rules in code.
- Drafts, version history, review before publishing, scheduled releases and translations.
- Hooks in code run before and after a change, a read or a delete.

## Documentation

- [Installation](https://nextlyhq.com/docs/getting-started/installation)
- [Configuration](https://nextlyhq.com/docs/configuration/nextly-config): [collections](https://nextlyhq.com/docs/configuration/collections), [Singles](https://nextlyhq.com/docs/configuration/singles) and [fields](https://nextlyhq.com/docs/configuration/fields)
- [Direct API](https://nextlyhq.com/docs/api-reference/direct-api) and [REST API](https://nextlyhq.com/docs/api-reference/rest-api)
- [Authentication and permissions](https://nextlyhq.com/docs/guides/authentication)
- [Building plugins](https://nextlyhq.com/docs/plugins)

## Related packages

- [`create-nextly-app`](https://www.npmjs.com/package/create-nextly-app): creates a Nextly project
- [`@nextlyhq/admin`](https://www.npmjs.com/package/@nextlyhq/admin): the admin
- [`@nextlyhq/plugin-page-builder`](https://www.npmjs.com/package/@nextlyhq/plugin-page-builder): the visual page builder
- [`@nextlyhq/adapter-postgres`](https://www.npmjs.com/package/@nextlyhq/adapter-postgres), [`@nextlyhq/adapter-mysql`](https://www.npmjs.com/package/@nextlyhq/adapter-mysql), [`@nextlyhq/adapter-sqlite`](https://www.npmjs.com/package/@nextlyhq/adapter-sqlite): database adapters
- [`@nextlyhq/storage-s3`](https://www.npmjs.com/package/@nextlyhq/storage-s3), [`@nextlyhq/storage-vercel-blob`](https://www.npmjs.com/package/@nextlyhq/storage-vercel-blob): file storage

Every Nextly package is released together, at the same version. See the [repository](https://github.com/nextlyhq/nextly) for all of them.

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Discord](https://discord.gg/t2qN6H5tMj) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)

---

_The `nextly` npm package name was kindly transferred by [Hamin Lee](https://hmart.app/en/). [Read the small story.](https://mobeenabdullah.com/blog/a-small-npm-story-from-pakistan-to-seoul)_
