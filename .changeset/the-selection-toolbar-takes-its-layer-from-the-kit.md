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

`@nextlyhq/ui` exports `DismissableLayer` (`@experimental`): a layer that closes on Escape or a press outside it, stacked with the kit's popovers, menus and dialogs. The admin's rich-text selection toolbar now takes it from `@nextlyhq/ui` rather than depending on `@radix-ui/react-dismissable-layer` itself, so the app installs one copy of the layer stack, at the range `@nextlyhq/ui` declares.

The plugin catalogue describes the AI plugin as its package does again: its provider option, the email its site owners get when the config changes providers, and its instructions collection. The rich-text toolbar's image button says Add image, as the Add menu beside it does.

The ESLint plugin's record of the SDK's surface includes the plugin email to site owners (`notify`, `defineSuperAdminEmail` and their types), so its stability rule knows them.
