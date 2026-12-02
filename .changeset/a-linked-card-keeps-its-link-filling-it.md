---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/mcp": patch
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

A linked Box, Card or Column stays clickable all over, whatever Position is set, and the panel says what would shrink its clickable area.

- **Default is drawn as Relative.** A linked container's link is laid over it, which needs the container positioned. A Position stored as Default is now drawn as Relative for a linked container on the published page, in previews and on the canvas. Relative, Absolute, Fixed and Sticky are drawn as set. Stored pages are unchanged.
- **Position says so.** Under Position, a linked container reads "Drawn as Relative, because this card is a link." Where a shared style it wears draws it as Default, which still wins, Position says "A shared style draws this card as Default, so only part of it is clickable." instead.
- **Effects inside are named.** Under Link, where a block inside has a transform, a filter, an opacity below 1 or a blend mode, which draws it over the link, the panel says "An effect on Box makes only part of this card clickable." with "Show me", which selects that block.
- **New, `@experimental`:** `drawsStretchedLink(definition, props)` from `@nextlyhq/blocks-react` says whether a block draws a stretched link.
