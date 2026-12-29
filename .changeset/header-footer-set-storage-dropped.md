---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

The old header & footer set storage is dropped (experimental). The page builder no longer declares the `layouts` collection, a page's `layout` field and `noHeaderFooter` switch, or the settings' `defaultLayout`, `seededLayout` and `defaultLayoutChangedBy`, so the next `nextly migrate:create` writes the drop of the `dc_layouts` and `dc_layouts_locales` tables and of those columns, and `nextly migrate` asks you to confirm it.

**Before you upgrade:** start the site once on 0.0.2-alpha.91 or 0.0.2-alpha.92 first, so its sets are carried over to each page's own header and footer. A site that upgrades straight from 0.0.2-alpha.90 or older loses its old headers and footers when the drop runs, and must rebuild them as components and choose them in Settings or on each page.

The carry-over and its notice are removed with the storage. A fresh site still starts with a starter header and footer, now chosen straight as the site's default header and footer.

Removed, with what to use instead:

- The composition action `set-layout`, and the composition manifest's `layouts` and `collections.layouts` (and the `ManifestLayout` type): choose a page's header and footer with its `header`, `noHeader`, `footer` and `noFooter` fields, and the site's with Settings (`/site/parts`). `PageActionResult` no longer has `layout`.
- `POST /transfer/layouts/:id/export` and `GET /default-layout/carry-over-notice`. A file exported from a set by an earlier release still imports, as components.
- A form post naming a set (`layout:<id>:<area>`) is refused. The forms service's `layouts` and `hiddenLayouts` stay, always empty and `0`.

Kept for older callers: `pageBuilderLayouts()` and its types (`readDefault` answers `null`, `layoutsCollection` is ignored), and `PartsSlugs.layouts`, now optional and ignored. The header and footer choices route (`/layouts/choices`) answers no sets and is now open to whoever may read components.
