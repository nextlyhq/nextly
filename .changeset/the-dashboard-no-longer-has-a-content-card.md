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

The dashboard no longer has a Content card. Every collection and Single is listed in the Content menu, so the card was a second copy of it. "Continue where you left off" keeps its place on the default dashboard, and the cards after it move up one.

- A saved dashboard that holds the Content card is drawn without it, every other card where it was. The saved layout is not changed.
- The card is no longer offered when you customize the dashboard, and saving a layout that names `core/content-table` is refused with a message pointing to the Content menu.
- A site config that names `core/content-table` in `admin.dashboard.hide` keeps starting and logs a warning: the card is gone already, so remove the entry. This now holds for every retired card in `hide`, such as `core/quick-create` and the `collection/` and `single/` cards, which used to stop start-up there.
- Named in `defaultLayout`, `overrides` or `replace`, `core/content-table` stops start-up with a message pointing to the Content menu: remove that entry. A `defaultLayout` entry marked `optional: true` is refused too, since no install has the card.
- The `CoreWidgetId` type no longer includes `core/content-table`, so a plugin naming it in `alternatives`, or a site naming it in `replace`, no longer type-checks: remove that entry. A widget that was only an alternative to the Content card then becomes an ordinary widget, offered and drawn like any other: a site that doesn't want it names it in `admin.dashboard.hide`.
- To create an entry, use the New button on its collection's list, or "New" and its name in the command palette (⌘K, or Ctrl+K), such as "New Post".
- The `system:content` widget source is unchanged, so a site's own card that reads it keeps working.
