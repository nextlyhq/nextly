# @nextlyhq/plugin-seo

The SEO plugin for [Nextly](https://nextlyhq.com): an SEO tab on each entry, the site's sitemap and robots.txt, redirects and a list of SEO problems.

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.
> The [plugin stability ladder](https://nextlyhq.com/docs/plugins/stability) says which parts are stable and which are experimental.

Each entry gets an SEO tab with a preview of how Google lists the page and how a shared link looks, updated as you type. The plugin's root imports no `next`, so it also works in a headless or admin-only project; its one Next.js helper lives at `@nextlyhq/plugin-seo/next`.

## Install

A new project from `npx create-nextly-app@alpha` already has it: the default Website start adds it. To add it to an existing Nextly project:

```bash
npm install --save-exact @nextlyhq/plugin-seo@alpha
```

Use the same version as your other Nextly packages: a core older than the plugin is refused at boot.

## Usage

Register it in your Nextly config:

```ts
import { defineConfig } from "nextly/config";
import { seoPlugin } from "@nextlyhq/plugin-seo";

export default defineConfig({
  collections: [
    /* pages, posts, ... */
  ],
  plugins: [seoPlugin()],
});
```

With both `collections` and `singles` left out, as here, SEO goes to every collection and Single the site defines, in code or in the Schema Builder, including types made later, and to Page Builder's `pages`. Users and media never get it, and neither does a plugin's collection unless its plugin marks it as the site's content (`siteContent: true`). Leave a type out with `exclude` (experimental), for example `seoPlugin({ exclude: ["audit-log"] })`.

To give SEO only to some types, name them. Then only the named types get it, and every other type is untouched:

```ts
seoPlugin({ collections: ["pages", "posts"], singles: ["home"] });
```

Then run `nextly migrate:create add_seo` and `nextly migrate`, so each type gains its `seo` column and the plugin's own tables exist. Entries carry the data under `seo`, for example `entry.seo.metaTitle`.

## Before you use it

- **SEO goes to every type by default.** With no `collections` or `singles` list, every collection and Single the site defines gets it, including types made later. Removing a list later moves the site to every type: run the migration again.
- **The sitemap and robots.txt need `withNextly()`.** They are served at the site root once `next.config` is wrapped in `withNextly()`, and the plugin needs the site's address (`baseUrl`). A site that ships its own `robots.txt` or sitemap keeps serving its own.
- **The sitemap is public.** It lists every published page's address in the types it covers, whatever their collection's read access. Hide a type with `hiddenTypes`, or list only some collections in `sitemap.collections`.
- **A preview, not a promise.** Google may write its own title. A long title or description is saved with a warning; `hardLengthLimits: true` refuses it instead.

## Documentation

- [SEO plugin](https://nextlyhq.com/docs/plugins/seo): fields, the SEO tab, the sitemap and robots.txt, redirects, Search Console and IndexNow, llms.txt, RSS feeds and every option
- [Routing and SEO](https://nextlyhq.com/docs/guides/routing-and-seo): page heads in a Next.js app

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/plugin-page-builder`](https://www.npmjs.com/package/@nextlyhq/plugin-page-builder): its pages get SEO like any other type

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
