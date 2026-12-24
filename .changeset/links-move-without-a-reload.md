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
"@nextlyhq/storage-vercel-blob": patch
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
"@nextlyhq/plugin-ai": patch
"@nextlyhq/plugin-accounts": patch
---

Links on a Page Builder page can move without a full reload. Give the page route `links: "soft"` (`@experimental`) and a link to another page of the site, from a menu, the logo, a button, a heading, an image, a quote's source or a list of pages, goes through Next.js's `<Link>`: only the page changes, and Next.js prefetches what the next page needs. Links to other sites, new tabs, downloads, files and addresses under `/api`, `/admin`, `/uploads` and `/_next` stay plain links. `linkPrefetch` (`"auto"`, the default, or `false`) chooses how a soft link prefetches; a page's working draft never prefetches. Unset, every link reloads the page, as before.

The route file `nextly plugins add @nextlyhq/plugin-page-builder` writes now turns it on. An existing site opts in by adding the option to its route. A site that counts page views when a page loads should count them on each move too; the docs show how.
