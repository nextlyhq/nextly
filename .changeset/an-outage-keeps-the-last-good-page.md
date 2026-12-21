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

When the database could not answer for a moment, a page drawn just then was kept and served to everyone without its header, menu and footer. A render Next.js keeps for later visitors (a build, or a page drawn again once due) now fails in production instead, so Next.js keeps serving the page's last good version, and a build stops rather than shipping pages without them.

<!-- NOT PROVEN YET: keep the next paragraph, without this line, only if the production run shows how a page never drawn before renders now. -->

A page that was never drawn before, or whose address is new, has no good version yet: its visitor gets an error page for that moment, where they got a page without its header and footer.

A page drawn anew on every visit keeps nothing for anyone else, so it is still drawn while the database is away: its content, without the header and footer, and the server log says why.

A list whose rows come from a named query is treated the same way. Whatever makes its query fail (its time running out, a read failing, its own code throwing, inputs it refuses, too many reads, rows it can't show), a render kept for later visitors fails and names the query, the list and the page. A build no longer ships the list's empty state in place of its rows. A query that reads fine but has nothing visitors may see still shows the empty state, and so does a page drawn on every visit, or in development, with the message an author sees.

Such a failure is now reported as itself during a prerender. Before, Next.js stopped the page for reading the current time while the error was made, and named that instead.

A page whose header and footer are set to None, and a site without a default Layout, are drawn as before.
