# @nextlyhq/plugin-page-builder

The visual page builder for [Nextly](https://nextlyhq.com): a drag-and-drop editor your clients and marketers use in the admin to build pages.

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.
> The [plugin stability ladder](https://nextlyhq.com/docs/plugins/stability) says which parts are stable and which are experimental.

Pages render on the server with React, and the core blocks add no JavaScript of their own. The editor's canvas draws your page with the same React renderer that serves it. It comes with 24 blocks, and a plugin can add your own React blocks to its editor, with their own settings (experimental).

## Install

A new project from `npx create-nextly-app@alpha` already has it: the default Website start adds the page builder. To add it to an existing Nextly project:

```bash
npm install --save-exact @nextlyhq/plugin-page-builder@alpha @nextlyhq/blocks-react@alpha @nextlyhq/builder@alpha @nextlyhq/plugin-sdk@alpha react-hook-form
```

Use the same version as your other Nextly packages. The plugin's other peers (`nextly`, `@nextlyhq/admin`, `@nextlyhq/ui`, `@tanstack/react-query`, `lucide-react`, `next`, `react`, `react-dom`) come with a Nextly project.

## Usage

Register the plugin in `nextly.config.ts`. It adds a `pages` collection whose edit screen is the page builder:

```ts
import { pageBuilder } from "@nextlyhq/plugin-page-builder";
import { defineConfig } from "nextly/config";

export default defineConfig({
  plugins: [pageBuilder()],
});
```

Then install it on your database and write the file that registers its screen with the admin:

```bash
npx nextly plugins install @nextlyhq/plugin-page-builder
npx nextly generate:types
```

To use the builder as one field of another collection or Single, use `blocks()`:

```ts
import { blocks } from "@nextlyhq/plugin-page-builder";
import { defineSingle, text } from "nextly/config";

export const Homepage = defineSingle({
  slug: "homepage",
  label: { singular: "Homepage" },
  fields: [
    text({ name: "title" }),
    blocks({ name: "layout", label: "Layout", blocks: { allow: ["core/*"] } }),
  ],
});
```

## Before you use it

- **Your site needs one route file to show the pages.** A plugin cannot add routes to a Next.js app. Add one catch-all route that calls `createPublicBlocksPage` from `@nextlyhq/blocks-react/next`; the docs give the whole file: [Render the pages](https://nextlyhq.com/docs/page-builder#render-the-pages).
- **A configured plugin must be installed.** Without `nextly plugins install`, a production boot refuses to start. Development starts without it, creating the plugin's tables itself, and warns only where its schema apply is turned off (`NEXTLY_DISABLE_BOOT_APPLY=1`). After upgrading, run `npx nextly migrate` before the new version starts.
- **Design and custom CSS reach published pages only when the route passes them** (`siteStyles`, `customCss`). Custom CSS and site code are checked on the server. The site's CSS and site code need the site settings permission and a signed-in person; an API key never saves them.
- **The editor needs a window at least 1280px wide.** Below that it shows the canvas and says where to edit instead.

## Documentation

- [Page builder](https://nextlyhq.com/docs/page-builder): install, the admin, rendering, limits
- [The editor](https://nextlyhq.com/docs/page-builder/editor) and the [Design panel](https://nextlyhq.com/docs/page-builder/design-panel)
- [pageBuilder() options](https://nextlyhq.com/docs/page-builder/options)
- [Add your own blocks](https://nextlyhq.com/docs/page-builder/contributed-blocks) (experimental)
- [Custom CSS](https://nextlyhq.com/docs/page-builder/custom-css) and [site code](https://nextlyhq.com/docs/page-builder/site-code)

## Related packages

- [`@nextlyhq/blocks-react`](https://www.npmjs.com/package/@nextlyhq/blocks-react): renders the pages with React Server Components
- [`@nextlyhq/builder`](https://www.npmjs.com/package/@nextlyhq/builder): the editor and its canvas
- [`@nextlyhq/blocks-engine`](https://www.npmjs.com/package/@nextlyhq/blocks-engine): the page document model
- [`@nextlyhq/plugin-sdk`](https://www.npmjs.com/package/@nextlyhq/plugin-sdk): the SDK this plugin is built on

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
