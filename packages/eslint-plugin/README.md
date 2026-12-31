# @nextlyhq/eslint-plugin

ESLint rules that keep admin UI on the design tokens, and name experimental plugin SDK use, for [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

## Install

```bash
npm install --save-exact --save-dev @nextlyhq/eslint-plugin@alpha
```

It needs ESLint 9 or 10, with a flat config. Keep it on the same version as your other Nextly packages. A plugin made with `create-nextly-app` has it already.

## Usage

```js
// eslint.config.mjs
import js from "@eslint/js";
import nextly from "@nextlyhq/eslint-plugin";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores(["dist", "node_modules"]),
  js.configs.recommended,
  tseslint.configs.recommended,
  nextly.configs.recommended,
]);
```

`recommended` turns on every rule: the design-token rules as errors, `no-experimental-sdk` as a warning. To pick rules one at a time, register the plugin as `@nextlyhq` and enable each, such as `"@nextlyhq/no-palette-classes": "error"`.

## Rules

Admin colours, spacing and radius come from tokens, so a surface built on them follows a retheme and switches between light and dark. These rules catch code that bypasses them:

- `no-palette-classes`: a Tailwind palette class such as `bg-red-500`. Use a token class such as `bg-destructive`.
- `no-hardcoded-colors`: a colour literal (`#e5e7eb`, `rgb(...)`, or a named colour such as `crimson`) where a colour goes. Black, white and transparent are allowed.
- `no-static-inline-style`: an inline `style` whose every value is constant. Use classes; a computed value is fine.
- `no-token-alpha-suffix`: an alpha suffix on a token (`` `${color}20` ``), which the browser drops. Use `color-mix(in oklch, var(--token) 12%, transparent)`.
- `no-experimental-sdk`: each `@experimental` surface of `@nextlyhq/plugin-sdk` you use. These may change in any release.

```ts
// ⚠ getCachedNextly is experimental
import { getCachedNextly } from "@nextlyhq/plugin-sdk";

// ✓ stable
import { definePlugin } from "@nextlyhq/plugin-sdk";
```

## Before you use it

- **Mark a real exception on its line,** with a reason, on the line itself or the line above. A per-line marker keeps later code covered, where disabling a rule for a file would not:

  ```jsx
  // design-lint-ok: matches the external brand swatch this embed must sit inside
  <div className="bg-red-500" />
  ```

- **`no-experimental-sdk` checks imports only by default.** Its `context: true` option also checks plugin-context members such as `ctx.db`, and `allow` lists surfaces you adopt on purpose.

## Documentation

- [API stability](https://nextlyhq.com/docs/plugins/stability#seeing-experimental-use-when-you-lint): what counts as experimental, and the `no-experimental-sdk` options
- [Styling your admin UI](https://nextlyhq.com/docs/plugins/admin-ui#styling-your-admin-ui): the tokens and how plugin styles use them

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/plugin-sdk`](https://www.npmjs.com/package/@nextlyhq/plugin-sdk): the plugin SDK `no-experimental-sdk` reads
- [`@nextlyhq/ui`](https://www.npmjs.com/package/@nextlyhq/ui): the components these rules keep on the tokens
- [`@nextlyhq/admin-css`](https://www.npmjs.com/package/@nextlyhq/admin-css): scopes and compiles a plugin's admin stylesheet

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
