# create-nextly-app

The official CLI for scaffolding a new Nextly CMS project.

<p align="center">
  <a href="https://www.npmjs.com/package/create-nextly-app"><img alt="npm" src="https://img.shields.io/npm/v/create-nextly-app?style=flat-square&label=npm&color=cb3837" /></a>
  <a href="https://github.com/nextlyhq/nextly/blob/main/LICENSE.md"><img alt="License" src="https://img.shields.io/github/license/nextlyhq/nextly?style=flat-square&color=blue" /></a>
  <a href="https://nextlyhq.com/docs"><img alt="Status" src="https://img.shields.io/badge/status-alpha-orange?style=flat-square" /></a>
</p>

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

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

The CLI walks you through:

1. Project name (or `.` to install in the current directory)
2. How to start (`website`, the default; `blank`; or `plugin`)
3. Where the site will run (not sure yet, Vercel, or your own server or Docker)
4. Database (`sqlite`, `postgres` or `mysql`), then its connection string (skipped for SQLite)
5. Features (Page Builder, SEO, Forms, more than one language) and where uploaded images are kept
6. Coding tools (Claude Code, Cursor, Codex) and whether they get their permission rules

### Which release a project gets

A project gets the release of Nextly its CLI belongs to: `create-nextly-app@<version>` declares `nextly` and every `@nextlyhq/*` package at exactly `<version>`, so the templates, the agent guide and the skills it writes match what is installed. To start on another release, run that release's CLI; to upgrade later, move every Nextly package to the new version together.

Adding Nextly to an app that already has a Nextly package at another version, or declared as a range, stops before changing anything and says what to set. With `--local-template`, the packages come from the `alpha` tag, the active release line, and `--use-yalc` links local builds.

After scaffolding, `pnpm dev` runs the project. Visit [http://localhost:3000/admin/setup](http://localhost:3000/admin/setup) to create the first admin user.

## Templates

| Template    | Description                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------- |
| **blank**   | Empty config. Define your own collections from scratch.                                       |
| **website** | The default. This release makes it as a Blank project with Page Builder, SEO and Forms added. |
| **plugin**  | A publishable Nextly plugin package, with a playground app to try it in.                      |

More templates (portfolio, e-commerce, SaaS admin) are planned.

### Plugin template

`--template plugin` creates a library to publish on npm rather than an app, so
it skips the schema-approach and database questions. Run from inside a
Next.js app, it still creates the plugin in its own directory.

- `src/` holds the plugin. Only the built `dist/` is published.
- `dev/` is a small Nextly app on SQLite that registers the plugin. `pnpm dev`
  runs it, and `/admin` opens signed in as `dev@nextly.local`, a user created
  on first start under `next dev` only.
- `pnpm test` boots the plugin in an in-memory Nextly; `pnpm build` builds it.

By default the plugin is copied from the template bundled in the CLI, and its
Nextly packages are pinned to that CLI's release, so its files and its
packages come from the same release. Any `--branch`, `main` included,
`--local-template` or `--use-yalc` uses the live template instead.

## Schema approaches

| Approach       | Description                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------------------- |
| **code-first** | Schemas live in `nextly.config.ts` plus files under `src/collections/`. Type-safe and version-controlled. |
| **visual**     | Schemas are defined in the Admin UI's Schema Builder. Stored in the database.                             |

The two approaches are not mutually exclusive: a code-first project can add UI-defined collections later, and vice versa.

## Non-interactive usage

Every answer has a flag, so a script, a CI job or a coding agent can make the same project with no questions.

```bash
# Blank project with PostgreSQL, the connection string on standard input
printf '%s' "$DATABASE_URL" | pnpm create nextly-app@alpha my-app --start blank --db postgres --database-url - --yes

# A site for Vercel with Page Builder and SEO
pnpm create nextly-app@alpha my-site --host vercel --features page-builder,seo --yes

# A plugin package with its playground app
pnpm create nextly-app@alpha my-plugin --start plugin --yes

# Check everything and print the plan as JSON; writes nothing
pnpm create nextly-app@alpha my-app --yes --dry-run --json

# Start from a team's preset file
pnpm create nextly-app@alpha my-app --preset ./team.json
```

Without a terminal, a run missing an answer stops before writing anything and names every flag it needs. `--json` (or `NEXTLY_OUTPUT=json`) writes one JSON document to standard output and everything else to standard error, and never asks. Without a terminal the output carries no colour or cursor codes.

## CLI flags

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
| `--preset <name\|file>`   |       | Start from a saved preset or a preset file; any other flag wins                                |                                           |
| `--yes`                   | `-y`  | Take the default for every answer not given                                                    | `false`                                   |
| `--dry-run`               |       | Check everything, the connection included, and print the plan; write, install and send nothing | `false`                                   |
| `--json`                  |       | One JSON document on standard output; asks nothing                                             | `false`                                   |
| `--branch <branch>`       | `-b`  | Retired: changes nothing (no start is downloaded any more)                                     |                                           |
| `--version`               | `-V`  | Print the CLI version                                                                          |                                           |
| `--help`                  | `-h`  | Show help text                                                                                 |                                           |

The Website start is not in this release yet: until it is, a run whose plan says Website, as `--yes` does, makes a Blank project with the Website's features (Page Builder, SEO and Forms) added, and says so. Other languages, image storage and the coding tools' permission rules are in the plan, and are not set up at creation yet: this release writes no permission rules, whatever `--agent-rules` says.

A new project is finished in this order once its packages are installed: each feature is added, its types are generated (`nextly generate:types`), its first migration is written (`nextly migrate:create initial`), and then, outside a git repository and without `--no-git`, a repository is made with a first commit holding every file the `.gitignore` admits. The `.env` file, which holds the generated secret and any connection string, is never in it. If the types or the migration cannot be written, the run stops with exit code 1, keeps the folder, makes no repository, and names the commands that finish the project. If git is missing or cannot commit (no name and email set, for example), the run leaves no repository, says why, names the commands, and still exits 0. With `--skip-install` none of these steps run: the run names them, in order, and exits 0.

A preset is a JSON file of answers with a format version, `{ "version": 1, "answers": { "start": "blank" } }`, and never holds the project name or a connection string; a key it doesn't know is refused. Saved presets live in `presets/` in your Nextly settings folder. Its JSON Schema is published as `create-nextly-app/preset.schema.json`.

The old flags keep working for a few releases and print their new spelling once: `-t`/`--template blank|plugin` is `--start`, `-d`/`--database` is `--db` (`postgresql` is accepted for `postgres`), and `--no-skills` is `--agents none`. `-a`/`--approach` changes nothing now, since code and the Schema Builder mix freely. `-t blog` is refused before anything is written: the Blog template was removed.

Run `pnpm create nextly-app@alpha --help` for the inline reference.

<details>
<summary><strong>Contributor flags</strong> (development only)</summary>

These flags exist for Nextly maintainers and contributors working on the framework locally. They are not intended for end-user projects and are not covered by the alpha-stability promise.

| Flag                      | Description                                                                                                                                         |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--local-template <path>` | Read templates from a local filesystem path instead of downloading them from GitHub.                                                                |
| `--skip-install`          | Skip the dependency-installation step. Useful when testing the scaffolder against unpublished package versions.                                     |
| `--use-yalc`              | Install Nextly packages from a local [yalc](https://github.com/wclr/yalc) store instead of npm. Used for end-to-end testing of unpublished changes. |

See [CONTRIBUTING.md](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md) for the local development workflow.

</details>

## Documentation

- [**Quick start**](https://nextlyhq.com/docs/getting-started/quick-start)
- [**Installation**](https://nextlyhq.com/docs/getting-started/installation)
- [**Project structure**](https://nextlyhq.com/docs/getting-started/project-structure)
- [**Templates**](https://nextlyhq.com/docs/templates)

## See also

- [`nextly`](https://github.com/nextlyhq/nextly/tree/main/packages/nextly): the core framework this CLI scaffolds.
- The [Nextly monorepo](https://github.com/nextlyhq/nextly) for the full ecosystem of packages.

## Community

- [**GitHub Discussions**](https://github.com/nextlyhq/nextly/discussions) for questions, ideas, and show-and-tell
- [**Issues**](https://github.com/nextlyhq/nextly/issues) for bug reports and feature requests
- [**Discord**](https://discord.gg/t2qN6H5tMj) for real-time chat with the team and other users
- [**Contributing guide**](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md) for local setup, the dev workflow, and PR conventions

## Contributing

Contributions of every size are welcome. Start with the [Contributing guide](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md) for local setup and PR conventions.

## Telemetry

Nextly sends anonymous usage data under a random ID, so the team can see which features are used and where installs fail. Never sent: your name or email, file paths or folder names, project or site names, URLs or host names, the names you give collections, fields or plugins, content of any kind, environment values, connection strings, keys, or error messages and stack traces.

The installer (`create-nextly-app`) and, from 0.0.2-alpha.88, the `nextly` CLI count runs the same way: runs by coding agents are counted and marked as an agent's, and so are runs in Docker, in production mode and with no terminal, while CI runs and deploy builds send nothing. The CLI sends at most one event for each command, with the command's name and how it ended, never an argument, option or value you typed. A running site sends three first-time milestones and one small daily summary from its server, while its "Share anonymous usage data" switch is on.

Earlier releases: the installer has sent this usage data since 0.0.2-alpha.86. Before 0.0.2-alpha.88, the `nextly` CLI sent the earlier usage data, as the installer did before 0.0.2-alpha.86, and sent nothing in CI, in Docker, with `NODE_ENV=production` or with no terminal. When a command failed, it sent the first word typed after `nextly`, and that word could be an option with its value, such as a folder path given as `--cwd=…`. Such an event is dropped before it is stored unless that word is a plain command name, so a path given this way is never stored. A running site sent nothing.

To turn it off, run `nextly telemetry disable`, set `NEXTLY_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1`, run the installer with `--no-telemetry`, or turn off a site's switch in its Settings. [nextlyhq.com/docs/telemetry](https://nextlyhq.com/docs/telemetry) lists every event and property, every way to turn it off, and what each earlier release sent.

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Free to use, modify, and distribute.
