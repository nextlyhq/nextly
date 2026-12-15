---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/builder": patch
"@nextlyhq/module-specifiers": patch
---

A change made in the page builder's Design panel (a color, a font, a text size, a spacing value, a shared style) now waits to be published. The builder and Preview show it at once; visitors keep seeing the design as it was last published, on every page, until it is published. Before, a Design edit reached the live site within about a second.

While changes wait, **Publish design changes · N** shows under the Design panel's title. It lists each change with its old and new value, publishes them all, or discards all of them or one. Publishing a page while design changes wait asks whether to publish them too, naming each. If someone else changed or published the same value after the list was opened, the publish is refused, nothing is published, and the message says who changed it. Publishing and discarding need the permission to change the site's design. The fluid text range set in Design waits too, with the sizes it remakes. The screen sizes, the CSS variable prefix and dark mode are site settings, not design changes: changing them in Settings still reaches the live site straight away, as do the order of the Design panel's lists and its built-in colors setting. While a change to a shared style waits, removing a screen size or undoing a removal is refused until it is published or discarded, since both change the shared styles too.

Upgrading changes nothing a visitor sees: the Site Style Single gains a nullable `designChanges` column, which `nextly migrate` adds, and which is empty on an existing site, so the values a site stored are its published design and nothing waits. `loadSiteStyle()` returns the published design; pass `draft: true` to draw the waiting changes. A route's `siteStyles` provider is now told whether the render may draw drafts: `read({ drafts })` is `true` only in a preview its draft gate grants the drafts of what the page embeds (as the builder's Preview opens), and such a read is never cached. Hand it on, `read: ({ drafts }) => loadSiteStyle({ nextly, defaults, draft: drafts })`, for Preview to show the waiting changes; a provider that ignores it shows the published design there too. New: the `SiteStylesReadContext` type from `@nextlyhq/blocks-react/next` (experimental).
