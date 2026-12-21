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

When the database could not answer for a moment, a page drawn just then was kept and served to everyone without its header, menu and footer. Such a render now fails in production, so Next.js keeps serving the page's last good version, and a build stops rather than shipping pages without them.

A page that was never drawn before, or whose address is new, has no good version yet: its visitor gets an error page for that moment, where they got a page without its header and footer.

<!-- NOT PROVEN YET: keep the next sentence, without this line, only if the production run shows it. -->

A page that is drawn anew on every visit has no good version to keep either, so it fails while the database is away.

A page whose header and footer are set to None, and a site without a default Layout, are drawn as before.
