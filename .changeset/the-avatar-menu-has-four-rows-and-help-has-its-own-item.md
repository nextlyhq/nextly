---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/mcp": patch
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

The avatar's menu is short again: your name, email and role, Account settings, Theme as one row of three buttons (light, dark, system) that apply at once and leave the menu open, and Sign out after a divider. The interface language is set on Account settings. Documentation, GitHub and Discord move to a new "?" Help item directly above the avatar (at the foot of the phone's menu drawer), each opening in a new tab, and stay in ⌘K; a plugin's `header.hide` takes a link away from both, and Help is left out when nothing is left in it.

Plugins that place an item in the person's menu (`header.place: "menu"`) keep the same declared item. The menu now shows the first two, in plugin order then as registered, under their own divider after Theme; a third and later item is offered in Help, under a divider, and in ⌘K's Actions, and in development the server says once at start-up which items moved. Items of equal plugin order now keep the order the plugins are registered in, rather than their labels' order.

The rail's foot no longer waits for the reader's permissions before it draws.
