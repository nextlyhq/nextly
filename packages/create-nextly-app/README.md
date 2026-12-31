# create-nextly-app

Creates a [Nextly](https://nextlyhq.com) project, or adds Nextly to an existing Next.js app. Nextly is an open-source Next.js CMS with a visual page builder.

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

## Quick start

One command creates a project with the admin and a database:

```bash
npx create-nextly-app@alpha my-app
```

pnpm, yarn and bun work too: `pnpm create nextly-app@alpha my-app`, `yarn create nextly-app@alpha my-app`, `bun create nextly-app@alpha my-app`.

Then start it and create the first admin:

```bash
cd my-app
npm run dev
```

Open [http://localhost:3000/admin/setup](http://localhost:3000/admin/setup). To show the page builder's pages on your site, add one route file: [render the pages](https://nextlyhq.com/docs/page-builder#render-the-pages).

Run it inside a Next.js app to add Nextly to that app instead. It asks before changing anything, and adds no pages of its own.

## What it asks

1. **Project name.** Use `.` for the current folder.
2. **How to start.** `Website` (the default) adds the page builder, SEO and Form Builder plugins. `Blank` is the CMS alone, and you build the front end in code. `Plugin` makes a plugin package for Nextly.
3. **Where the site will run:** not sure yet, Vercel, or your own server or Docker.
4. **Database:** SQLite (the default), PostgreSQL or MySQL, and its connection string.
5. **Features:** page builder, SEO, forms, more languages, and where uploaded images are kept.
6. **Coding tools:** Claude Code, Grok Build (formerly Cursor) and Codex get the project's agent guide and skills.

## Before you use it

- **The Website start's own pages aren't in this release yet.** A Website run makes a Blank project, adds its features with `nextly plugins add`, and says so.
- **Features need an installed database.** With PostgreSQL or MySQL and no connection string, with `--skip-install`, or with Yarn Plug'n'Play, the features aren't added; the next steps print the command for each.
- **Languages and image storage are recorded in the plan,** but not set up when the project is created. The next steps say where to add them.
- **One release, every package.** `create-nextly-app@<version>` pins `nextly` and every `@nextlyhq/*` package at exactly `<version>`. To start on another release, run that release's CLI; to upgrade, move every Nextly package together.
- **Git.** Outside a repository, and without `--no-git`, it makes one with a first commit. `.env`, which holds the generated secret and any connection string, is never committed.

## Usage without questions

Every answer has a flag, so a script, a CI job or a coding agent can make the same project with no questions:

```bash
# A Blank project on PostgreSQL, the connection string read from standard input
printf '%s' "$DATABASE_URL" | npx create-nextly-app@alpha my-app --start blank --db postgres --database-url - --yes

# A site for Vercel with the page builder and SEO
npx create-nextly-app@alpha my-site --host vercel --features page-builder,seo --yes

# Check everything and print the plan as JSON; writes nothing
npx create-nextly-app@alpha my-app --yes --dry-run --json
```

Without a terminal, a run missing an answer stops before writing anything and names the flags it needs. `--json` writes one JSON document to standard output and never asks. `npx create-nextly-app@alpha --help` lists every flag.

### Flags

| Flag                      | Short | Description                                                                                    | Default                                   |
| ------------------------- | ----- | ---------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `--start <start>`         |       | `website`, `blank`, `plugin`                                                                   | `website`                                 |
| `--host <host>`           |       | Where the site runs: `unsure`, `vercel`, `server`                                              | `unsure`                                  |
| `--db <db>`               |       | `sqlite`, `postgres`, `mysql`                                                                  | `sqlite`; `postgres` with `vercel`        |
| `--database-url <url>`    |       | Connection string, or `-` to read it from standard input                                       | `DATABASE_URL`                            |
| `--features <list>`       |       | Comma-separated `page-builder`, `seo`, `forms`, `languages`, or `none`                         | Website: `page-builder,seo,forms`         |
| `--languages <list>`      |       | Language codes such as `fr,pt-BR`; English is always first                                     | `en`                                      |
| `--images <storage>`      |       | `local`, `vercel-blob`, `s3`, `later`                                                          | `vercel-blob` with `vercel`; else `local` |
| `--agents <list>`         |       | Comma-separated `claude-code`, `cursor`, `codex`, or `none`                                    | all three                                 |
| `--agent-rules <yes\|no>` |       | Whether the coding tools get their permission rules; recorded in the plan, not set up yet      | `yes`                                     |
| `--package-manager <pm>`  |       | `npm`, `pnpm`, `yarn`, `bun`                                                                   | the one that ran the CLI                  |
| `--git` / `--no-git`      |       | Make a git repository with a first commit                                                      | `--git` outside a repository              |
| `--join-workspace`        |       | Inside a monorepo, add the project to the workspace's list and install from its root, unasked  | asked; outside a terminal, not joined     |
| `--preset <name\|file>`   |       | Start from a saved preset or a preset file; any other flag wins                                |                                           |
| `--yes`                   | `-y`  | Take the default for every answer not given                                                    | `false`                                   |
| `--dry-run`               |       | Check everything, the connection included, and print the plan; write, install and send nothing | `false`                                   |
| `--json`                  |       | One JSON document on standard output; asks nothing                                             | `false`                                   |
| `--branch <branch>`       | `-b`  | Retired: changes nothing (no start is downloaded any more)                                     |                                           |
| `--version`               | `-V`  | Print the CLI version                                                                          |                                           |
| `--help`                  | `-h`  | Show help text                                                                                 |                                           |

### Inside a monorepo

Made in a folder inside a workspace (a `pnpm-workspace.yaml`, or a `package.json` with `workspaces`, in a parent folder of the same repository), a project is installed with the workspace's package manager, whichever command started the CLI. `--package-manager` naming another is refused. The CLI asks whether to add the folder to the workspace's list (yes by default). It adds the folder's exact path, never widening a glob, and keeps the file as it was everywhere else. Then it allows the native builds in the workspace's settings and installs from its root. Without a terminal, or with `--yes`, a folder the workspace's list does not name is not added unless `--join-workspace` is given: the steps to join are printed instead, and nothing in the workspace changes. A folder the list already names, by its path or a glob, is a member already, so it is installed from the root without asking. That install may allow the native builds in the root's settings and update the lockfile, as any member's install would. pnpm, npm and Bun workspaces are joined. For a Yarn workspace, the steps are printed. If the workspace has a `turbo.json`, it is left as it is, and the CLI prints what the pipeline needs: the build migrates the database, so the migration should not run inside a cached task.

The old flags still work for now and print their new spelling: `-t`/`--template blank|plugin` is `--start`, `-d`/`--database` is `--db`, and `--no-skills` is `--agents none`. `-t blog` is refused: the Blog template was removed.

<details>
<summary><strong>Contributor flags</strong> (development only)</summary>

These flags are for people working on Nextly itself, not for your projects.

| Flag                      | Description                                                                                                                                         |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--local-template <path>` | Read the starts from a local folder instead of the ones bundled with the CLI.                                                                       |
| `--skip-install`          | Skip the dependency-installation step. Useful when testing the scaffolder against unpublished package versions.                                     |
| `--use-yalc`              | Install Nextly packages from a local [yalc](https://github.com/wclr/yalc) store instead of npm. Used for end-to-end testing of unpublished changes. |

See [CONTRIBUTING.md](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md) for the local development workflow.

</details>

## Documentation

- [Installation](https://nextlyhq.com/docs/getting-started/installation): every question, flag and preset
- [Quick start](https://nextlyhq.com/docs/getting-started/quick-start)
- [Project structure](https://nextlyhq.com/docs/getting-started/project-structure)
- [Templates](https://nextlyhq.com/docs/templates)

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core this CLI installs
- [`@nextlyhq/plugin-page-builder`](https://www.npmjs.com/package/@nextlyhq/plugin-page-builder): the visual page builder the Website start adds

## Telemetry

The installer sends anonymous usage data under random IDs: never your name, code, content, file paths or secrets. Run it with `--no-telemetry`, run `nextly telemetry disable`, or set `NEXTLY_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1` to turn it off on that machine. [What Nextly sends](https://nextlyhq.com/docs/telemetry) lists every event.

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
