# @nextlyhq/builder

The visual page builder's editor (shell, canvas and edit operations) for [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.
> This package is experimental: its exports may change between alpha releases.

The official page builder plugin, `@nextlyhq/plugin-page-builder`, mounts this editor in the admin. The editor knows nothing about Nextly itself: it never fetches, saves, publishes or checks a permission. The host that mounts it does.

## Install

Install it beside the page builder plugin, at the same version:

```bash
npm install --save-exact @nextlyhq/plugin-page-builder@alpha @nextlyhq/builder@alpha @nextlyhq/blocks-react@alpha @nextlyhq/plugin-sdk@alpha
npm install react-hook-form
```

The plugin declares this package as a peer dependency. A package manager that does not install peers for you leaves it out, and the plugin's admin screens then fail to load. `lucide-react`, `@nextlyhq/ui`, React and React DOM are peers too; a Nextly project already has them.

## Usage

In a Nextly site there is nothing to import: the plugin draws the editor on the page's builder screen. To mount the editor in a host of your own, render the shell and fill its slots:

```tsx
import { BuilderShell } from "@nextlyhq/builder/shell";
import "@nextlyhq/ui/styles.css"; // the design system: tokens and reset
import "@nextlyhq/builder/styles.css"; // the editor's own rules

<BuilderShell
  onExit={() => router.push("/admin/pages")}
  renderPanel={panel => <MyPanel kind={panel} />}
  inspector={<MyInspector />}
  topBar={<MyTopBar />}
  breadcrumb={<MyBreadcrumb />}
>
  <MyCanvas />
</BuilderShell>;
```

The root entry has no React, so a script or a route can use its parts on the server. For example, the page checks the editor lists:

```ts
import type { BlockDocument } from "@nextlyhq/blocks-engine";
import { CORE_PAGE_CHECKS, runPageChecks } from "@nextlyhq/builder";

/** What needs attention on a stored page, one line per item. */
export function pageProblems(content: BlockDocument): string[] {
  const { findings } = runPageChecks({ document: content }, CORE_PAGE_CHECKS);
  return findings.map(each => `${each.what}: ${each.block ?? "the page"}`);
}
```

## Before you use it

- **Both stylesheets are required, and nothing fails without them.** `@nextlyhq/builder/styles.css` holds the editor's own rules and builds on `@nextlyhq/ui/styles.css` (or the admin's stylesheet, which contains it) for the `--nx-*` tokens and the base reset. Without the builder's sheet, the shell renders as a stack of full-width blocks. In development, the shell warns in the console when the design system's sheet is missing.
- **The shell needs 1280px.** Below that width it does not squeeze: it shows the canvas and says where to edit instead.
- **Only `@nextlyhq/builder/shell` is a client entry.** The root, `/geometry`, `/shell-state` and `/ops` entries contain no React, and the package's exports map refuses any other path.
- **The canvas draws with `@nextlyhq/blocks-react`,** the renderer that serves published pages. The canvas is a frame of its own, so block code that measures itself or listens to the window reaches it through its element's `ownerDocument` or `useBlockEnvironment()`, not the globals.

## Documentation

- [The editor](https://nextlyhq.com/docs/page-builder/editor), including page checks
- [Page builder](https://nextlyhq.com/docs/page-builder): install and render the pages
- [Your own blocks](https://nextlyhq.com/docs/page-builder/contributed-blocks): custom inspectors and the frame a block runs in
- [Compose through the API](https://nextlyhq.com/docs/page-builder/compose-through-the-api): edit operations and `@nextlyhq/builder/ops`

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/plugin-page-builder`](https://www.npmjs.com/package/@nextlyhq/plugin-page-builder): the plugin that mounts this editor
- [`@nextlyhq/blocks-engine`](https://www.npmjs.com/package/@nextlyhq/blocks-engine): the document model every edit produces
- [`@nextlyhq/blocks-react`](https://www.npmjs.com/package/@nextlyhq/blocks-react): the renderer the canvas draws with

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
