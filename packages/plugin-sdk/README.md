# @nextlyhq/plugin-sdk

The SDK for building plugins for [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.
> An alpha plugin SDK for schema, services, routes, admin UI and permissions. Parts are marked
> experimental; pin exact versions.

Import from this package rather than from `nextly` directly: what it exports is the plugin API,
and anything it does not export may change in any release.

## Install

Start a new plugin from the plugin template. It gives you the package and a `dev/` folder with
a small Nextly app that loads your plugin, for trying it out locally:

```bash
npm create nextly-app -- --template plugin
```

Or add the SDK to an existing package:

```bash
npm install --save-exact @nextlyhq/plugin-sdk@alpha
```

`nextly` is a peer dependency: use the same version as the SDK. `@nextlyhq/admin` and `react`
are optional peers, needed only for the `@nextlyhq/plugin-sdk/client` and
`@nextlyhq/plugin-sdk/admin` entries. The main entry has no React, so a plugin without admin UI
never loads React on the server.

Add the `nextly-plugin` keyword to your plugin's `package.json`, so `nextly plugins add` can
recognise it.

## Usage

A plugin that adds a collection and a permission, and logs each new entry:

```ts
// src/plugin.ts
import { defineCollection, text } from "nextly";
import { definePlugin } from "@nextlyhq/plugin-sdk";

const Greetings = defineCollection({
  slug: "greetings",
  fields: [text({ name: "message", required: true })],
});

export const helloPlugin = () =>
  definePlugin({
    name: "@acme/nextly-plugin-hello",
    version: "0.1.0",
    // The Nextly versions this plugin works with, checked when the app starts.
    nextly: ">=0.0.2-alpha.63",
    contributes: {
      collections: [Greetings],
      permissions: [
        { action: "send", resource: "greeting", label: "Send Greeting" },
      ],
    },
    init(ctx) {
      // ctx.self holds your collections' slugs after any rename by the app.
      ctx.events.on(
        `collection.${ctx.self.collections.greetings}.created`,
        () => {
          ctx.logger.info("greeting created");
        }
      );
    },
  });
```

The app registers it in its config:

```ts
// nextly.config.ts
import { defineConfig } from "nextly";
import { helloPlugin } from "@acme/nextly-plugin-hello";

export default defineConfig({
  plugins: [helloPlugin()],
});
```

After a restart the Greetings collection shows in the admin, and each new greeting writes a
line to the server log.

## Before you use it

- **The stability ledger.** [`STABILITY.md`](https://github.com/nextlyhq/nextly/blob/main/packages/plugin-sdk/STABILITY.md)
  marks each export `@public` or `@experimental`. The `@public` surface becomes
  semver-protected at 1.0; until then, pin exact versions. An `@experimental` export can change
  in any release. Experimental parts include `ctx.db`, `ctx.hooks`, `secret()`, `useCan` and
  `<Can>`, and admin dashboard widgets.
- **Hooks and events differ.** Use a hook (`ctx.hooks`) to change or stop an operation inside
  its transaction. Use an event (`ctx.events`) to react after it commits; events are best-effort
  and can be dropped.
- **Never hardcode your own slugs.** An app can rename your collections with
  `plugin.rename({...})`. Reach them through `ctx.self`.
- **Choose the `nextly` range with care.** Its floor is the release that added the newest core
  API your plugin calls. See
  [Choosing the `nextly` range](https://nextlyhq.com/docs/plugins/author-guide#choosing-the-nextly-range).

## Documentation

- [Plugin author guide](https://nextlyhq.com/docs/plugins/author-guide)
- [API reference](https://nextlyhq.com/docs/plugins/api-reference), with every entry point
- [API stability](https://nextlyhq.com/docs/plugins/stability)
- [Testing a plugin](https://nextlyhq.com/docs/plugins/testing)
- [Plugin error reference](https://nextlyhq.com/docs/plugins/error-reference)

## Building from source

In the Nextly repository, build with `pnpm turbo build --filter=@nextlyhq/plugin-sdk...`, which
builds `nextly` and `@nextlyhq/admin` first. This package's types are generated against their
built `dist/`, so `pnpm build` run alone here against an old or missing core build fails with
`TS2305: Module 'nextly' has no exported member` errors that are not real API mismatches.

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/plugin-page-builder`](https://www.npmjs.com/package/@nextlyhq/plugin-page-builder):
  the Visual Page Builder, an official plugin built on this SDK
- [`@nextlyhq/ui`](https://www.npmjs.com/package/@nextlyhq/ui): components for the admin UI a
  plugin adds
- [`@nextlyhq/admin-css`](https://www.npmjs.com/package/@nextlyhq/admin-css): compiles a
  plugin's `admin.styles`

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
