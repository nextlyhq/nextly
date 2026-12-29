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

The MCP plugin gains the page an AI app's sign-in opens, `@nextlyhq/plugin-mcp/admin` (`@experimental`), in the approval page's bar and card. It comes with AI app sign-in, which isn't served in this version, so nothing changes for a site.

- **Who asks.** The app's name as its own claim, who published its details, where it sends the person back to, and as whom it acts. For a request the app itself got wrong, the page offers the way back, on a click.
- **What it may do and see.** A person chooses both, and allows the app or doesn't. Read only is chosen until they choose otherwise, and an app can be given only what they can read themselves. If what was offered has changed meanwhile, the page asks again.
- **"Allow" only where nobody can frame the page.** It is offered where the headers the page is sent with keep every other site from showing it in a frame. Where they don't, the page says why and links to what the site has to send.
- **How it went.** The page says so, then goes back to the app after a moment or on a click. A request that can't go on is told in words of its own: it expired or was used, the app asked to return to an address it didn't register, the site doesn't know, can't check, can't work with or blocks the app, the person's role may not connect apps, AI access is off, or agents are paused. Someone who holds "Manage AI access" gets a link to the page where the last two are changed.

A plugin's page drawn on its own (`frame: "solo"`) takes the whole height of the window.
