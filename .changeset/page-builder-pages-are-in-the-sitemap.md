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

Page Builder pages are now in the site's sitemap, and the homepage is listed at its language's home root (`/`, or `/de` for a language under a prefix), never at its own address. With the SEO plugin installed, each published page is listed at its address in every language it's published in, and drafts are left out. Publishing, unpublishing or deleting a page, or setting another homepage, shows in the sitemap the next time it's read. The homepage's canonical link names the root too. The SEO plugin also gives each page a canonical link to its own address, as it does for your own collections.

A page's address is the Page Builder's `pagePreviewPath`, or `/{slug}` when you haven't set one. That's the address the Page Builder already serves pages at. A `pagePreviewPath` that can't be a public address, such as `/{slug}.html`, still serves your pages as before, but they stay out of the sitemap and the start warns once: use a template like `/{slug}` to list them. Leaving the site with no homepage gives the root back to your site, with no redirect from it to the old homepage. The same goes for a deploy that switches to `siteHomePage: "code"`: the SEO plugin no longer redirects the root to the old homepage's own address. This holds on any site, with or without a Page Builder homepage: a page or entry that sat at `/` and moves to another address no longer leaves a redirect from `/`, because the root stays the site's. Setting the homepage while the same page is being saved no longer fails when the database ends the choice as a deadlock: the choice runs again. A page can no longer take an address an entry of your own already holds. Saving it is refused with "/about (en) is already the address of another page. Choose another address for this entry." On the first start after upgrading, existing pages are recorded without refusing anything. Where an entry already holds a page's address, the entry keeps it, and the page is left out of the sitemap and listed among the SEO plugin's problems until you give it another address.

For plugin authors (experimental):

- A plugin's collection marked `siteContent: true` can declare `publicAddress`, and Nextly then treats it like a collection the site declares itself.
- `ctx.publicAddresses.siteRoot({ collection, holderIn })` lets such a plugin choose which of its entries is served at the site's home root. `publicAddressOf` and the sitemap then name the root for it.
- `publicAddressesOf(type, entries, locale)` reads many entries' addresses at once.
- `withSiteRootsRead(work)` reads the home root once per collection and language for a scope of many address reads, such as a sitemap.
- `isRetryableConflict(dialect, error)` (from `@nextlyhq/plugin-sdk/schema`) says whether a transaction ended as a deadlock or a serialization failure, so a plugin can run it again.
- `publicAddressProblem(publicAddress, kind, fields)` says why an address can't be a type's, by the rule a start uses, so a plugin deriving one from its host's options can leave out one the start would refuse.
- `ctx.publicAddresses.recheck(documents, transaction)` works out again what documents hold, exactly as their saves would. Use it when a choice like the home root moves addresses without saving the documents.
