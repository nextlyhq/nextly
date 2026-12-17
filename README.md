<p align="center">
  <a href="https://nextlyhq.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/nextly-github-banner-dark.webp">
      <img alt="Nextly: an open-source Next.js CMS with a visual page builder that runs inside your Next.js app." src="./.github/assets/nextly-github-banner-light.webp" width="100%">
    </picture>
  </a>
</p>

# Nextly: open-source Next.js CMS with a visual page builder

Nextly is an open-source Next.js CMS with a visual page builder. It runs inside your Next.js app, keeps content in your own database, and is MIT licensed and in alpha.

It's for developers who build sites other people edit. You build the site with Next.js and React. After you set it up and deploy it, your clients and marketers edit content and build pages by drag and drop in the admin.

<p>
  <a href="https://nextlyhq.com/docs"><strong>Docs</strong></a> ·
  <a href="https://nextlyhq.com/page-builder"><strong>Page builder</strong></a> ·
  <a href="https://nextlyhq.com"><strong>Website</strong></a> ·
  <a href="https://github.com/nextlyhq/nextly/discussions"><strong>Discussions</strong></a> ·
  <a href="https://discord.gg/t2qN6H5tMj"><strong>Discord</strong></a>
</p>

<p>
  <a href="https://www.npmjs.com/package/nextly"><img alt="npm alpha" src="https://img.shields.io/npm/v/nextly/alpha?style=flat-square&label=npm%20alpha&color=333333" /></a>
  <a href="https://github.com/nextlyhq/nextly/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/nextlyhq/nextly/ci.yml?branch=main&style=flat-square&label=CI" /></a>
</p>

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

## Quick start

One command creates a project with the admin and a database:

```bash
npx create-nextly-app@alpha my-app
```

The installer asks a few questions. Its default start, Website, creates the project with the official page builder, SEO and Form Builder plugins added. The default database is SQLite. With PostgreSQL or MySQL, give the connection string, or the installer prints the command that adds each plugin.

```bash
cd my-app
npm run dev
```

Open [localhost:3000/admin/setup](http://localhost:3000/admin/setup) and create the first admin. To show the page builder's pages on your site, add one route file: [render the pages](https://nextlyhq.com/docs/page-builder#render-the-pages).

pnpm, yarn and bun work too, and Nextly can be added to an existing Next.js app: see the [installation guide](https://nextlyhq.com/docs/getting-started/installation). Installing Nextly needs no account and no licence key. The installer sends anonymous usage data; see [Telemetry](#telemetry) for how to turn it off.

## What you get

### The CMS

- **Content types in code or in the admin.** Create content types in code or in the admin. Both ways feed the same Nextly runtime, admin and APIs.
- **Inside your Next.js app, or headless.** Read content straight from your database in your page code (the Direct API), or over REST, so it also works as a headless CMS behind another front end.
- **Typed.** `nextly generate:types` writes types for your collections, Singles and field groups, those made in code and those made in the admin's Schema Builder, so a Direct API call is type-checked.
- **Drafts, versions and review.** Working drafts with autosave, a version history you can compare and restore from, and review before publishing for the collections and Singles you choose (not for the page builder's built-in Pages).
- **Scheduled publishing.** Group up to 200 documents' changes into a Content Release and publish or unpublish them together at a time you choose, with a scheduler configured.
- **Languages.** Translate collections, singles and components, with a fallback language when a translation is missing.
- **Roles and permissions.** Role-based permissions for each collection and action, plus field-level read and write rules in code.
- **Media.** A media library, stored on local disk by default, or on S3 and S3-compatible services (such as Cloudflare R2) or Vercel Blob.
- **Your database.** PostgreSQL 15 or later, MySQL 8 or later, or SQLite 3.38 or later. SQLite works on your own computer and on a single server. On Vercel and similar hosts, use PostgreSQL or MySQL.
- **Connect the rest of your stack.** Signed webhooks with retries and a delivery log, background jobs run by calling one endpoint from your scheduler, and sign-in for your team with email and password, sessions and API keys.

### Official plugins

- **Visual page builder.** A drag-and-drop page builder your clients use in the admin. Pages render on the server with React, and the core blocks add no JavaScript of their own. It comes with 24 blocks, and a plugin can add your own React blocks to its editor (experimental). [Page builder docs](https://nextlyhq.com/docs/page-builder)
- **SEO.** An SEO tab on each entry with a preview of how Google lists the page, plus the site's sitemap and robots.txt once they are set up. [SEO docs](https://nextlyhq.com/docs/plugins/seo)
- **Form Builder.** Build forms and capture submissions. [Form Builder docs](https://nextlyhq.com/docs/plugins/form-builder)

Nextly also has an alpha plugin SDK for schema, services, routes, admin UI and permissions, so you can write your own plugins. Parts are marked experimental; pin exact versions.

## A small example

A `nextly.config.ts` with one content type:

```ts
import { defineConfig, defineCollection, text, richText } from "nextly";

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

Editors manage posts in the admin. Your page code reads them with the Direct API (`@nextly-config` is the path alias new projects have for `nextly.config.ts`):

```ts
import { getNextly } from "nextly";
import config from "@nextly-config";

const nextly = await getNextly({ config });
const posts = await nextly.find({ collection: "posts", limit: 10 });
```

The [blog tutorial](https://nextlyhq.com/docs/getting-started/build-a-blog) builds a full example step by step.

## Packages

Every Nextly package is released together, at the same version.

| Package                           | What it is                                                |
| --------------------------------- | --------------------------------------------------------- |
| **create-nextly-app**             | Creates a Nextly project, or adds Nextly to a Next.js app |
| **nextly**                        | The CMS: runtime, Direct API and REST API, permissions    |
| **@nextlyhq/admin**               | The admin your team and clients use                       |
| **@nextlyhq/plugin-page-builder** | The visual page builder plugin                            |
| **@nextlyhq/plugin-seo**          | The SEO plugin                                            |
| **@nextlyhq/plugin-form-builder** | The Form Builder plugin                                   |
| **@nextlyhq/plugin-sdk**          | Build your own plugins                                    |

Also published:

- **Databases:** `@nextlyhq/adapter-postgres`, `@nextlyhq/adapter-mysql`, `@nextlyhq/adapter-sqlite`, and `@nextlyhq/adapter-drizzle`, the Drizzle ORM layer they share.
- **File storage:** `@nextlyhq/storage-s3` (Amazon S3 and S3-compatible services) and `@nextlyhq/storage-vercel-blob`.
- **Page builder parts:** `@nextlyhq/builder` (the editor), `@nextlyhq/blocks-engine` (the page document model) and `@nextlyhq/blocks-react` (renders pages with React Server Components).
- **Admin parts:** `@nextlyhq/ui` (React components for plugins and custom admin screens), `@nextlyhq/admin-css` (builds the admin's CSS) and `@nextlyhq/eslint-plugin` (lint rules for admin UI code).
- **Experimental plugins:** `@nextlyhq/plugin-mcp`, an MCP plugin, off by default: an agent with an API key can read what its key may read and where documents stand in review, and can submit a document for review; no tool approves, publishes or changes content. `@nextlyhq/plugin-accounts` lets a site's visitors sign up, sign in and look after their own account, never reaching the admin. `@nextlyhq/plugin-ai` sets which AI providers a site may call, which model serves each role and who may use AI.

## Requirements

| Tool     | Supported                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------- |
| Node.js  | 22.22.2 or a later 22.x, 24.15 or a later 24.x, or 26 and later                                                |
| Next.js  | [Supported versions](https://nextlyhq.com/docs/getting-started/installation#requirements), with the App Router |
| React    | [Supported versions](https://nextlyhq.com/docs/getting-started/installation#requirements)                      |
| Database | PostgreSQL, MySQL or SQLite: see [database support](https://nextlyhq.com/docs/database/support)                |

## Documentation

- [Installation](https://nextlyhq.com/docs/getting-started/installation): a new project or an existing Next.js app
- [Quick start](https://nextlyhq.com/docs/getting-started/quick-start) and the [blog tutorial](https://nextlyhq.com/docs/getting-started/build-a-blog)
- [Content types and fields](https://nextlyhq.com/docs/configuration), and the [Schema Builder](https://nextlyhq.com/docs/schema-builder) for making them in the admin
- [Page builder](https://nextlyhq.com/docs/page-builder)
- [Direct API](https://nextlyhq.com/docs/api-reference/direct-api) and [REST API](https://nextlyhq.com/docs/api-reference/rest-api)
- [Deployment](https://nextlyhq.com/docs/guides/deployment) and [upgrading](https://nextlyhq.com/docs/guides/upgrading)
- [Building plugins](https://nextlyhq.com/docs/plugins)

### With a coding agent

Every new Nextly project ships with an AGENTS.md and CLAUDE.md written for coding agents, and with agent skills for installing Nextly, collections, authentication and deploying. The skills are also published with each release:

```bash
npx skills add nextlyhq/nextly
```

## Community and contributing

- [Discussions](https://github.com/nextlyhq/nextly/discussions) for questions and ideas
- [Issues](https://github.com/nextlyhq/nextly/issues) for bugs and feature requests
- [Discord](https://discord.gg/t2qN6H5tMj) to chat with the team and other developers
- [Contributing guide](./CONTRIBUTING.md) for local setup and pull requests. From a fresh clone, `pnpm install && pnpm dev:app` starts a working admin with demo content.
- [Security policy](./SECURITY.md) to report a vulnerability privately
- [Code of Conduct](./CODE_OF_CONDUCT.md)

[Compare Nextly with other CMSs](https://nextlyhq.com/compare) · [Roadmap](https://nextlyhq.com/roadmap)

<a href="https://vercel.com/open-source-program"><img alt="Part of the Vercel Open Source Program" src="https://vercel.com/oss/program-badge-2026.svg" /></a>

Part of the [Vercel Open Source Program](https://vercel.com/open-source-program).

## Telemetry

Nextly sends anonymous usage data under random IDs: never your name, code, content, file paths or secrets. The installer and the `nextly` CLI send it, and so does a running site while its "Share anonymous usage data" switch is on.

To turn it off, run the installer with `--no-telemetry` or run `nextly telemetry disable` (both cover that machine), turn off the site's switch in Settings, or set `NEXTLY_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1` on the machine or server. [What Nextly sends](https://nextlyhq.com/docs/telemetry) lists every event.

## License

[MIT](./LICENSE.md)
