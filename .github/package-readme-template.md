# Package README template

Every published package's `README.md` follows this template. npm shows that file as the
package page, so it is the first thing many developers read about a package.

The root `README.md` tells the whole story of Nextly. A package README answers one question:
what this package does, and how to install and use it. It links to the docs for the rest.

## Rules

- **One line first.** Under the H1, one sentence: what the package does, ending "for
  [Nextly](https://nextlyhq.com)". Keep the npm `description` in `package.json` close to it.
  Only the `nextly` package, the root README and the GitHub About line repeat the full
  sentence: "Nextly is an open-source Next.js CMS with a visual page builder. It runs inside
  your Next.js app, keeps content in your own database, and is MIT licensed and in alpha."
- **The alpha note, word for word.** "Nextly is in alpha. APIs may change before 1.0. Pin
  exact versions in production." Packages marked experimental say so in the same note.
- **Install with the alpha tag and an exact version**: `npm install --save-exact <package>@alpha`.
  Name the peer dependencies a new project does not already have.
- **One complete example**, short enough to copy. Say where it goes and what you should see.
- **Defaults and limits that change behaviour** go under "Before you use it": a default that
  applies more widely than a reader expects, a step the installer does not do, a limit that
  surprises. Leave the section out when there is nothing to say.
- **Depth belongs in the docs.** Full option lists, internals, export maps and contributor
  notes go to nextlyhq.com/docs or a file beside the package, not the npm page.
- **No badges.** npm already shows the version, licence and downloads.
- **Plain words.** No setup times, no "production-ready", no "first" or "only". Say "create
  content types in code or in the admin"; the docs may call that tool the "Schema Builder".
  Every claim must be true in the released version.
- **Absolute links.** npm does not resolve links relative to the repository.

`pnpm check:docs-claims` holds every published README to four sections: an alpha or stability
note, an Install or Usage section, a Related packages section and a License section.

## Template

````md
# @nextlyhq/package-name

[What this package does] for [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

## Install

```bash
npm install --save-exact @nextlyhq/package-name@alpha
```

[Peer dependencies to add, if any. Use the same version as your other Nextly packages.]

## Usage

[Where the example goes.]

```ts
[A minimal, complete example.]
```

[What you should see.]

## Before you use it

[Defaults, limits and setup steps that change behaviour. Leave out when empty.]

## Documentation

- [Guide name](https://nextlyhq.com/docs/...)

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [Other related packages, one line each]

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
````
