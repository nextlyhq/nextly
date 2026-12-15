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

The Page Builder previews Tablet at 820px and Mobile at 390px, a typical tablet and phone, instead of at 1024px and 640px, the widest screens of each range. A preview width is a sample, not a limit: the site's screen sizes still decide where the layout switches, so Mobile at 390px shows the phone layout. A site's own sizes are previewed the same way, always inside each size's own widths: a phone size at 390px, a tablet size at 820px and a wider one at 1280px, or the nearest width the size styles, so a Tablet up to 768px is previewed at 768px. Each device button's tooltip now ends with its preview width ("Tablet · up to 1024px · previewed at 820px"), Reset goes back to it, and the admin's page preview offers a site's sizes at the same widths. For code: `previewWidth()` from `@nextlyhq/builder/shell` and `siteStyleViewports()` from `@nextlyhq/plugin-page-builder` now return these preview widths rather than each size's `maxWidth`; read a size's own bound from its definition, or from `widthForBreakpoint()`, which is unchanged. The rule itself is `typicalPreviewWidth()` in `@nextlyhq/blocks-engine` (with `deviceKind()` and `TYPICAL_PREVIEW_WIDTHS`), so any surface previewing a site's sizes can offer the same widths.
