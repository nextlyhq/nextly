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

The MCP plugin keeps a table of the AI apps a site knows, `mcp__apps`, and checks the client IDs and return addresses AI apps will sign in with (`@experimental`). A person who holds "Manage AI access" can add an app that publishes no client metadata document by hand, through `GET`, `POST` and `DELETE` on `<path>/apps` under the MCP endpoint, and the site gives it a client ID (`nextly-app-…`) to paste into the app; an API key is refused there, whatever it holds. Return addresses are https, or http to this computer (`127.0.0.1`, `[::1]` or `localhost`, on any port); app links such as `cursor://` are refused for now. No sign-in endpoint is served yet. The table comes with the endpoint: a site with `enabled: true` runs `nextly migrate` after upgrading, and a site that turns the endpoint on runs `nextly plugins install @nextlyhq/plugin-mcp`, which applies it. The MCP docs say what the table doesn't check: an app published on another name of the site's domain, or returning to a page on the site, can look like the site itself; a change to an app's published details is used without telling anyone; stored apps' rows are not cleaned up; and an app's name loses its zero-width joiners.
