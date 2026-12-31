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

Existing header & footer sets are carried over to each page's own header and footer, then retired (experimental). The first time an upgraded site starts, every page keeps drawing exactly what it drew:

- The site's default header and footer are set from its default set.
- A page on another set follows the site default for a part the two share, and names the component for a part that differs. A part the set leaves empty becomes None.
- A page with "No header or footer" on gets None for both. A page naming a set that isn't published, or no longer exists, keeps following the site default.
- A published page's unsaved edit is carried over the same way. Each page's history says why it changed, and nothing is published.

It needs no migration and no command. If the carry-over stops part way, the sets and the site's default set stay, every page draws as before, and the start logs a warning; the next start or jobs run finishes it. A part a set names with a component that was never published couldn't be drawn; the page names that component and shows the site's default for the part until it is published. A backup or archive made before the upgrade is carried over the same way. A file exported from a set now imports its header and footer as components, and no set.

From its first pass the set routes (`/layouts/:id/make-default`, `/layouts/:id/remove`, and the routes behind the builder's set view) answer "not found", and every other write to a set is refused, so no set changes while pages are carried over. Once it has finished, the sets are no longer offered:

- The `layouts` collection's entries are removed. Its admin screens, its REST entries routes and a Direct API call made for a person or an API key answer "not found", and every write to it is refused; `/transfer/layouts/:id/export` finds no set.
- A page's `layout` field and `noHeaderFooter` switch are no longer written, and a person's or API key's read leaves them out. A write that still sends them keeps its meaning for each part neither it nor the page chose itself: the switch gives None, and a set that still exists gives the part it draws. This holds from the carry-over's first pass.
- The collection and the two fields stay declared as storage in this release, so no migration drops them; a later release removes them.

Publishing a page whose own header or footer isn't published now tells you what shows meanwhile.

Compatibility, for code that used the sets:

- `effectiveLayoutFor` and `EffectiveLayoutDeps` are removed from `@nextlyhq/plugin-page-builder`. Use `effectivePartsFor`, which answers per part.
- Instead of the `layouts` REST and Direct API, a page's `layout` and its `noHeaderFooter`, read and write a page's `header`, `noHeader`, `footer` and `noFooter` fields. The site's defaults are the `defaultHeader`, `noDefaultHeader`, `defaultFooter` and `noDefaultFooter` fields of the `page-builder-settings` Single.
- `pageBuilderLayouts()` and `PAGE_BUILDER_SETTINGS_SLUG` stay: the route's provider for the per-part choices, and the Single the defaults live in.
