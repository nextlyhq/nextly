# @nextlyhq/admin-css

Build tooling that scopes and compiles a plugin's admin stylesheet for [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

The Nextly admin runs inside your app's own page, so every CSS rule it loads must stay under `.nextly-admin`. A rule that escapes restyles your site. This package keeps a plugin's styles inside that wrapper. It runs at build time; nothing imports it at run time.

## Install

```bash
npm install --save-exact --save-dev @nextlyhq/admin-css@alpha
```

Keep it on the same version as your other Nextly packages. It brings its own Tailwind CLI, so you don't need Tailwind on your `PATH`.

## Usage

Point the `nextly-build-admin-css` command at your Tailwind entry file and an output path, in your plugin's `package.json`:

```json
{
  "scripts": {
    "build:css": "nextly-build-admin-css src/admin.css dist/admin.css"
  }
}
```

It compiles with Tailwind, scopes every rule under `.nextly-admin`, checks the result, and minifies it. Declare the output as your plugin's `admin.styles`.

With a build pipeline of your own, call the same functions:

```js
import { scopeCss, checkAdminStyles } from "@nextlyhq/admin-css";

const scoped = scopeCss(compiledCss);

// Returns the problems it found; an empty array means the stylesheet is safe.
const issues = checkAdminStyles({ css: scoped });
for (const issue of issues) {
  console.error(`${issue.severity}: ${issue.message}`);
}
```

`findUnscopedRules(css)` lists the rules that escaped, and `scopeSelector(selector)` and `isScoped(selector)` work on one selector. The other exports are steps of the admin's own build.

## Before you use it

- **The command refuses to write the file** when a rule escapes `.nextly-admin` or a colour property holds a hardcoded colour. Use the `--nx-*` tokens through `var()` or the token utilities, so your styles follow light and dark mode.

## Documentation

- [Styling your admin UI](https://nextlyhq.com/docs/plugins/admin-ui#styling-your-admin-ui): the token preset, the safelisted utilities and `admin.styles`

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/plugin-sdk`](https://www.npmjs.com/package/@nextlyhq/plugin-sdk): for building a plugin that adds admin UI
- [`@nextlyhq/ui`](https://www.npmjs.com/package/@nextlyhq/ui): the components and design tokens
- [`@nextlyhq/eslint-plugin`](https://www.npmjs.com/package/@nextlyhq/eslint-plugin): lint rules that keep admin UI on the tokens

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
