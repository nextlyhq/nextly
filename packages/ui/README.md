# @nextlyhq/ui

The React components and design tokens the admin is built from, for plugins and custom UI in [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.
> This package keeps a stability ledger that marks each export `@public` or `@experimental`.
> The `@public` surface becomes semver-protected at 1.0; until then, pin exact versions.

The components are built on Radix primitives and Tailwind CSS. Use them in a plugin's admin pages, or in any React app that should look like the admin.

## Install

```bash
npm install -E @nextlyhq/ui@alpha
```

`-E` saves the exact version. It needs `react`, `react-dom` and `lucide-react` (0.400 or later), which a Nextly project already has. Keep it on the same version as your other Nextly packages.

## Usage

Import the stylesheet once at your app's root, then use the components:

```tsx
import "@nextlyhq/ui/styles.css";
import { Button } from "@nextlyhq/ui";

<Button variant="outline">Click me</Button>;
```

The button renders fully styled, with no build setup. Dark mode turns on under a `.dark` class. Inside a Nextly admin plugin, import no stylesheet: the admin already provides the tokens.

The full list of components, with each one's stability tier, is in [STABILITY.md](https://github.com/nextlyhq/nextly/blob/main/packages/ui/STABILITY.md). `cn` comes from `@nextlyhq/ui/utils` and `uiPreset` from `@nextlyhq/ui/tailwind-preset`, not the root: the root is a client module, and these two are safe in a server component or a Tailwind config.

## Before you use it

Pick one stylesheet:

| Import                           | Use when                                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------------- |
| `@nextlyhq/ui/styles.css`        | The app is yours end to end. It styles the whole document, Tailwind's reset included.           |
| `@nextlyhq/ui/styles.scoped.css` | You add a few components to an existing app. Every rule stays inside a `.nextly-ui` element.    |
| `@nextlyhq/ui/theme.css`         | You run Tailwind yourself. It carries the tokens and the component rules, and is always needed. |

**Your own Tailwind v4 build** imports the tokens and scans the package:

```css
/* app/globals.css */
@import "tailwindcss";
@import "@nextlyhq/ui/theme.css";
@source "../node_modules/@nextlyhq/ui/dist";
```

The tokens are complete OKLCH colours (`--nx-background`, `--nx-primary`, `--nx-border`). Use them as `var(--nx-primary)`, never inside `hsl()`.

**A Tailwind v3 build** adds `uiPreset` from `@nextlyhq/ui/tailwind-preset`, imports `theme.css`, and lists `./node_modules/@nextlyhq/ui/dist/**/*.{js,mjs,cjs}` in `content`. Without that path the components render unstyled, with no error.

**The scoped stylesheet** needs a wrapper element, and dark mode goes on that element, not higher up the page:

```tsx
import "@nextlyhq/ui/styles.scoped.css";

<div className="nextly-ui">
  <Button>Save</Button>
</div>;
```

Your own headings, lists and form controls outside the wrapper keep their styles.

### Overlays need a portal container

With the scoped stylesheet, AlertDialog, Command, ContextMenu, Dialog, DropdownMenu, Popover, Select, Sheet and Tooltip draw their overlay in `document.body`, outside the wrapper, so the menus they open are unstyled. Point them back inside with `PortalProvider`:

```tsx
import { useState } from "react";
import { PortalProvider } from "@nextlyhq/ui";
import "@nextlyhq/ui/styles.scoped.css";

function Kit({ children }: { children: React.ReactNode }) {
  const [container, setContainer] = useState<HTMLElement | null>(null);

  return (
    <div className="nextly-ui" ref={setContainer}>
      <PortalProvider container={container}>{children}</PortalProvider>
    </div>
  );
}
```

The container is held in state, not a `useRef`, so the overlays render again once the element exists. With `styles.css` none of this is needed.

## Documentation

- [Plugin UI authoring guide](https://github.com/nextlyhq/nextly/blob/main/packages/ui/docs/plugin-ui-authoring.md): the tokens, dark mode, container queries and the design lint
- [Admin UI for plugins](https://nextlyhq.com/docs/plugins/admin-ui)
- [Stability ledger](https://github.com/nextlyhq/nextly/blob/main/packages/ui/STABILITY.md)

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/admin`](https://www.npmjs.com/package/@nextlyhq/admin): the admin panel built from these components
- [`@nextlyhq/plugin-sdk`](https://www.npmjs.com/package/@nextlyhq/plugin-sdk): the API for plugins, including their admin pages

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
