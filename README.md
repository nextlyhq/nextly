<!-- Add a social preview image at GitHub repo Settings → Social preview to control the link card shown when this repo is shared. -->

<p align="center">
  <a href="https://nextlyhq.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/nextly-github-banner-dark.webp">
      <img alt="Nextly" src="./.github/assets/nextly-github-banner-light.webp" width="100%">
    </picture>
  </a>
</p>

<p align="left">
  <a href="https://nextlyhq.com/docs"><strong>Docs</strong></a> ·
  <a href="https://github.com/nextlyhq/nextly/discussions"><strong>Discussions</strong></a> ·
  <a href="https://github.com/nextlyhq/nextly/issues"><strong>Issues</strong></a> ·
  <a href="https://discord.gg/t2qN6H5tMj"><strong>Discord</strong></a> ·
  <a href="https://nextlyhq.com"><strong>Website</strong></a>
</p>

<p align="left">
  <a href="https://www.npmjs.com/package/nextly"><img alt="npm" src="https://img.shields.io/npm/v/nextly?style=flat-square&label=npm&color=cb3837" /></a>
  <a href="https://github.com/nextlyhq/nextly/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/nextlyhq/nextly/ci.yml?branch=main&style=flat-square&label=CI" /></a>
  <a href="https://github.com/nextlyhq/nextly/blob/main/LICENSE.md"><img alt="License" src="https://img.shields.io/github/license/nextlyhq/nextly?style=flat-square&color=blue" /></a>
  <a href="https://github.com/nextlyhq/nextly/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/nextlyhq/nextly?style=flat-square&color=yellow" /></a>
  <a href="https://github.com/nextlyhq/nextly/commits/main"><img alt="Last commit" src="https://img.shields.io/github/last-commit/nextlyhq/nextly?style=flat-square&color=green" /></a>
</p>

<p align="left">
  <a href="https://vercel.com/open-source-program">
    <img alt="Vercel OSS Program" src="https://vercel.com/oss/program-badge-2026.svg" />
  </a>
</p>

<br/>

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

Nextly is an open-source Next.js CMS with a visual page builder. It runs inside your Next.js app, keeps content in your own database, and is MIT licensed and in alpha.

Developers define the content model in TypeScript, or build it in the admin with the Visual Schema Builder; either way it is the same data model. Your team then composes pages in the Visual Page Builder, translates them, keeps a version history, and schedules what goes live. The database can be PostgreSQL, MySQL or SQLite. SQLite is great on your own machine and on a single server; on Vercel, choose PostgreSQL.

## Why Nextly?

- **Model in code, or in the admin.** Define your content types (we call them collections) in TypeScript, or build them in the Visual Schema Builder. Same data model either way.
- **Compose pages visually.** The Visual Page Builder gives your team a canvas of blocks your developers registered. Pages render on the server, and the core blocks add no JavaScript of their own.
- **Run in several languages.** The same site in multiple locales, with a fallback when a translation is missing. Each language has its own draft and published state, so you can publish one language without publishing the rest.
- **Keep a version history.** Compare any two versions of a document and restore one. Restoring snapshots the current state first, so nothing is destroyed.
- **Schedule what goes live.** Group entries into a release and publish or unpublish them together, at a time you choose.
- **Control who can edit what.** Roles and permissions, down to individual fields.
- **Connect it to the rest of your stack.** Webhooks with signing secrets and retries, background jobs, and dashboard widgets in the admin.
- **Extend it.** A plugin SDK covering schema, services, routes, admin UI and permissions. The Visual Page Builder is itself a plugin.
- **Typed from your config.** `nextly generate:types` writes types for the collections, singles and field groups in your config. Those made in the Visual Schema Builder get none.
- **Your database, your storage.** PostgreSQL, MySQL, or SQLite. Local disk by default; Amazon S3 and S3-compatible services (Cloudflare R2, DigitalOcean Spaces, Supabase Storage, self-hosted servers), Vercel Blob, or UploadThing for production.
- **Self-hosted, MIT-licensed.** Your stack, your data, no vendor lock-in.

## Quickstart

```bash
# pnpm
pnpm create nextly-app@alpha my-app

# npm
npx create-nextly-app@alpha my-app

# yarn
yarn create nextly-app@alpha my-app

# bun
bun create nextly-app@alpha my-app
```

That's it. Follow the prompts and you'll have a running CMS with an admin panel and a database.

> Prefer a manual setup? See the [installation guide](https://nextlyhq.com/docs/getting-started/installation) for clone-and-configure instructions, Docker, and database options.

## A tiny example

A minimal `nextly.config.ts` that defines a `posts` collection and exposes a typed API:

```ts
import {
  defineConfig,
  defineCollection,
  text,
  richText,
  relationship,
} from "nextly";

const Posts = defineCollection({
  slug: "posts",
  fields: [
    text({ name: "title", required: true }),
    richText({ name: "body" }),
    relationship({ name: "author", relationTo: "users" }),
  ],
});

export default defineConfig({
  collections: [Posts],
});
```

Set `DATABASE_URL` (and `DB_DIALECT`) in your `.env`; Nextly picks the dialect automatically. `Posts.title` and `Posts.body` are typed end to end, queryable via REST or Direct API, and editable from the admin panel.

## Packages

### Core

| Package               | Description                                                     |
| --------------------- | --------------------------------------------------------------- |
| **nextly**            | Core CMS: database, services, REST and Direct APIs, RBAC, hooks |
| **@nextlyhq/admin**   | Admin dashboard and management interface                        |
| **@nextlyhq/ui**      | Headless UI components shared across packages and plugins       |
| **create-nextly-app** | CLI scaffold for new Nextly projects                            |

### Page builder

| Package                     | Description                                                       |
| --------------------------- | ----------------------------------------------------------------- |
| **@nextlyhq/builder**       | The Visual Page Builder editor: shell, canvas, and op store       |
| **@nextlyhq/blocks-engine** | Block document model, tree operations, and validation. No runtime |
| **@nextlyhq/blocks-react**  | React Server Component renderer for block documents               |

### Database adapters

| Package                        | Description                                                                                     |
| ------------------------------ | ----------------------------------------------------------------------------------------------- |
| **@nextlyhq/adapter-postgres** | PostgreSQL adapter (recommended for production)                                                 |
| **@nextlyhq/adapter-mysql**    | MySQL adapter                                                                                   |
| **@nextlyhq/adapter-sqlite**   | SQLite adapter (great on your own machine and on a single server; on Vercel, choose PostgreSQL) |

### Storage adapters

| Package                           | Description                |
| --------------------------------- | -------------------------- |
| **@nextlyhq/storage-s3**          | Amazon S3 or S3-compatible |
| **@nextlyhq/storage-vercel-blob** | Vercel Blob storage        |
| **@nextlyhq/storage-uploadthing** | UploadThing storage        |

### Plugins

Nextly has a plugin SDK, in alpha: pin exact versions. The Visual Page Builder is itself a plugin.

| Package                           | Description                                                                                                           |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **@nextlyhq/plugin-page-builder** | Visual Page Builder: blocks, canvas, server-first rendering                                                           |
| **@nextlyhq/plugin-seo**          | SEO fields and a sitemap for your content                                                                             |
| **@nextlyhq/plugin-form-builder** | Visual form builder and submission capture                                                                            |
| **@nextlyhq/plugin-sdk**          | Build your own plugins: schema, services, routes, admin UI                                                            |
| **@nextlyhq/plugin-mcp**          | Experimental, off by default: a read-only MCP endpoint with one tool that tells an agent what its credential may read |
| **@nextlyhq/plugin-accounts**     | Experimental: site accounts for visitors who sign up, sign in and keep their own account, never staff                 |
| **@nextlyhq/plugin-ai**           | Experimental, opt-in: AI for a site, with the providers it may call, a model per role, and who may use AI             |

> Nextly is in alpha, and some plugin surfaces are still settling. The [stability ladder](https://nextlyhq.com/docs/plugins/stability) says which parts are stable today and which are experimental.

### Tooling

| Package                       | Description                                                        |
| ----------------------------- | ------------------------------------------------------------------ |
| **@nextlyhq/adapter-drizzle** | Shared Drizzle ORM adapter logic behind the database adapters      |
| **@nextlyhq/admin-css**       | Scopes and compiles the admin CSS, for the admin build and plugins |
| **@nextlyhq/eslint-plugin**   | ESLint rules keeping admin UI on the design-token system           |

## Requirements

| Tool       | Minimum                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| Node.js    | `^22.22.2 \|\| ^24.15.0 \|\| >=26.0.0` (not 23 or 25; Node 24 LTS recommended)                                 |
| pnpm       | 9+ recommended; npm, yarn, and bun also supported                                                              |
| Next.js    | [Supported versions](https://nextlyhq.com/docs/getting-started/installation#requirements), App Router required |
| React      | [Supported versions](https://nextlyhq.com/docs/getting-started/installation#requirements)                      |
| TypeScript | 5+                                                                                                             |

### Database support

| Database                                                  | Minimum | Notes                                                                                                          |
| --------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| [PostgreSQL](https://nextlyhq.com/docs/database/postgres) | 15.0+   | Standard PG, Neon (also reachable via Vercel Marketplace), Supabase, RDS, Aurora PG, Railway, Cloud SQL.       |
| [MySQL](https://nextlyhq.com/docs/database/mysql)         | 8.0+    | MariaDB, TiDB, Aurora MySQL, PlanetScale, Vitess on best-effort.                                               |
| [SQLite](https://nextlyhq.com/docs/database/sqlite)       | 3.38+   | Bundled with `better-sqlite3`. Great on your own machine and on a single server; on Vercel, choose PostgreSQL. |

See the [database support docs](https://nextlyhq.com/docs/database/support) for the full version policy and cloud-provider notes.

## Documentation

- [**Installation**](https://nextlyhq.com/docs/getting-started/installation): add Nextly to a new or existing project
- [**Quick start**](https://nextlyhq.com/docs/getting-started/quick-start): create a project, start it and create the first admin
- [**Tutorial: build a blog**](https://nextlyhq.com/docs/getting-started/build-a-blog): posts and categories, step by step
- [**Configuration**](https://nextlyhq.com/docs/configuration): collections, singles, fields, hooks
- [**Visual Schema Builder**](https://nextlyhq.com/docs/schema-builder): define schema in the admin UI
- [**Authentication & permissions**](https://nextlyhq.com/docs/guides/authentication): RBAC, API keys, JWT
- [**REST API**](https://nextlyhq.com/docs/api-reference/rest-api) and [**Direct API**](https://nextlyhq.com/docs/api-reference/direct-api)
- [**Database**](https://nextlyhq.com/docs/database): Postgres, MySQL, SQLite adapters
- [**Admin customization**](https://nextlyhq.com/docs/admin/customization): extend the dashboard
- [**Plugin development**](https://nextlyhq.com/docs/plugins): build your own integrations
- [**Deployment**](https://nextlyhq.com/docs/guides/deployment): Vercel, Docker, and more

### With a coding agent

Skills that teach Claude Code, Codex, Cursor and other agents to install
Nextly, define collections, set up authentication and deploy live in
[`skills/`](./skills). Add them to your project with:

```bash
npx skills add nextlyhq/nextly
```

## Examples

- [**Blog template**](./templates/blog): production-quality blog with seeded content, RSS, sitemap, search
- [**Blank template**](./templates/blank): minimal starter for building from scratch

## How Nextly compares

Nextly draws inspiration from each of these projects. The table compares Nextly against the most common Next.js CMS choices, both self-hosted and SaaS. If you want a fully managed SaaS that you do not run yourself, Sanity is the strongest pick on the right; if you want to own your stack and your data, look at the left.

Checked on 2026-10-16 against each project's own documentation, linked below.

| Dimension                      | Nextly                  | Payload                   | Strapi v5                                       | Sanity                                                  |
| ------------------------------ | ----------------------- | ------------------------- | ----------------------------------------------- | ------------------------------------------------------- |
| License                        | MIT                     | MIT                       | MIT (+ EE)                                      | MIT (Studio); proprietary SaaS (Content Lake)           |
| Self-hostable                  | yes                     | yes                       | yes                                             | no (the Studio can be; the Content Lake is hosted SaaS) |
| Hosted in your Next.js app     | yes                     | yes                       | no (separate Node server)                       | no (Studio mounts in your app; data is hosted SaaS)     |
| Code-first schema              | yes                     | yes                       | partial (`strapi generate` writes JSON schemas) | yes                                                     |
| Visual schema builder          | yes                     | no                        | yes (in development only)                       | no                                                      |
| Both code-first **and** visual | yes                     | no                        | partial                                         | no                                                      |
| Database / storage             | Postgres, MySQL, SQLite | Postgres, MongoDB, SQLite | Postgres, MySQL/MariaDB, SQLite                 | Sanity Content Lake (managed)                           |

"Partial" for Strapi: a content type is a JSON schema file, written by `strapi generate` or by the admin's Content-type Builder, and the builder works in development only.

Sources:

- **Nextly:** [licence](./LICENSE.md), [installation](https://nextlyhq.com/docs/getting-started/installation), [configuration](https://nextlyhq.com/docs/configuration), [Visual Schema Builder](https://nextlyhq.com/docs/schema-builder), [database support](https://nextlyhq.com/docs/database/support).
- **Payload:** [licence](https://github.com/payloadcms/payload/blob/main/LICENSE.md), [what Payload is](https://payloadcms.com/docs/getting-started/what-is-payload), [databases](https://payloadcms.com/docs/database/overview).
- **Strapi:** [licence](https://github.com/strapi/strapi/blob/develop/LICENSE), [installation](https://docs.strapi.io/cms/installation/cli), [CLI](https://docs.strapi.io/cms/cli), [Content-type Builder](https://docs.strapi.io/cms/features/content-type-builder), [databases](https://docs.strapi.io/cms/configurations/database).
- **Sanity:** [Studio licence](https://github.com/sanity-io/sanity/blob/main/LICENSE), [setup and deployment](https://www.sanity.io/docs/setup-and-deployment), [Studio in Next.js](https://www.sanity.io/docs/nextjs/embedding-sanity-studio-in-nextjs), [Content Lake](https://www.sanity.io/docs/content-lake).

## Roadmap

See [`nextlyhq.com/roadmap`](https://nextlyhq.com/roadmap) for what's next.

## Community

- [**GitHub Discussions**](https://github.com/nextlyhq/nextly/discussions) for questions, ideas, and show-and-tell
- [**Issues**](https://github.com/nextlyhq/nextly/issues) for bug reports and feature requests
- [**Discord**](https://discord.gg/t2qN6H5tMj) for real-time chat with the team and other users
- [**Contributing guide**](./CONTRIBUTING.md) for local setup, the dev workflow, and PR conventions
- [**Code of Conduct**](./CODE_OF_CONDUCT.md) for how we behave as a community

## Contributing

Contributions of every size are welcome: typo fixes, new database adapters, plugins, docs improvements, anything. Start with the [Contributing guide](./CONTRIBUTING.md) for local setup, the development workflow, and our PR/commit conventions.

Local boot is one command: `pnpm install && pnpm dev:app` from a fresh clone lands a working `/admin` with seeded demo content. SQLite by default, no Docker required. `pnpm dev:postgres` and `pnpm dev:mysql` are opt-in if you want to test against those.

## Telemetry

Nextly sends anonymous usage data under a random ID, so the team can see which features are used and where installs fail. Never sent: your name or email, file paths or folder names, project or site names, URLs or host names, the names you give collections, fields or plugins, content of any kind, environment values, connection strings, keys, or error messages and stack traces.

The installer (`create-nextly-app`) and, from 0.0.2-alpha.88, the `nextly` CLI count runs the same way: runs by coding agents are counted and marked as an agent's, and so are runs in Docker, in production mode and with no terminal, while CI runs and deploy builds send nothing. The CLI sends at most one event for each command, with the command's name and how it ended, never an argument, option or value you typed. A running site sends three first-time milestones and one small daily summary from its server, while its "Share anonymous usage data" switch is on.

Earlier releases: the installer has sent this usage data since 0.0.2-alpha.86. Before 0.0.2-alpha.88, the `nextly` CLI sent the earlier usage data, as the installer did before 0.0.2-alpha.86, and sent nothing in CI, in Docker, with `NODE_ENV=production` or with no terminal. When a command failed, it sent the first word typed after `nextly`, and that word could be an option with its value, such as a folder path given as `--cwd=…`. Such an event is dropped before it is stored unless that word is a plain command name, so a path given this way is never stored. A running site sent nothing.

To turn it off, run `nextly telemetry disable`, set `NEXTLY_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1`, run the installer with `--no-telemetry`, or turn off a site's switch in its Settings. [nextlyhq.com/docs/telemetry](https://nextlyhq.com/docs/telemetry) lists every event and property, every way to turn it off, and what each earlier release sent.

## License

[MIT](./LICENSE.md). Free to use, modify, and distribute.
