# @nextlyhq/blocks-react

The React Server Component renderer for page builder pages, usable with or without the CMS, for [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

It turns a block document into a React tree on the server, and the core blocks add no JavaScript of their own. The editor's canvas draws with the same renderer.

## Install

Install it in your own app, beside the page builder plugin: your app's route renders the public pages.

```bash
npm install --save-exact @nextlyhq/blocks-react@alpha
```

Keep it on the same version as your other Nextly packages. `next` and `nextly` are optional peers, needed only for the `@nextlyhq/blocks-react/next` entry.

## Usage

Serve the pages from one catch-all route:

```tsx
// src/app/(frontend)/[...slug]/page.tsx
import { createPublicBlocksPage } from "@nextlyhq/blocks-react/next";

const route = createPublicBlocksPage({
  collections: ["pages"],
  field: "content",
});

export async function generateStaticParams() {
  const params = await route.generateStaticParams();
  // Next.js refuses an empty list when Cache Components is on.
  return params.length > 0 ? params : [{ slug: ["not-found"] }];
}

export const { generateMetadata } = route;
export const instant = false;
export default route.ContentPage;
```

Each published page now renders at its address and is served from the cache. Media ids and links to entries resolve through the CMS.

The root entry imports no `next/*`, no admin code and no CMS runtime, so a plain React app, a test or a script can render a document with nothing else installed:

```tsx
import {
  createBlockResolver,
  createStandaloneContext,
  PageRenderer,
  type BlockDocument,
} from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";

declare const doc: BlockDocument;

const context = createStandaloneContext({
  // A media object, not a URL: an image needs its alt text and size.
  resolveMedia: async id => ({ url: `/uploads/${id}`, alt: "" }),
  resolveEntryPath: async (collection, id) => `/${collection}/${id}`,
});

export function Page() {
  return (
    <PageRenderer
      document={doc}
      context={context}
      blocks={createBlockResolver(coreBlocks)}
    />
  );
}
```

## Before you use it

- **`createPublicBlocksPage` reads as trusted.** It skips your collections' access rules and pre-renders every page for every visitor. Where access rules decide who may read, call `createBlocksPage` with the same options: it reads as each visitor, renders on each request and has no `generateStaticParams`. Which one you call is the security choice.
- **The site's design reaches published pages only through `siteStyles`.** Breakpoints and design saved in the editor show on the canvas, but a route without `siteStyles` does not read them. The full route is in [Render the pages](https://nextlyhq.com/docs/page-builder#render-the-pages).
- **Custom CSS needs its own option.** Pass `customCss` to the route, or custom CSS is saved but never shown.
- **The page still loads Next.js.** "No JavaScript of their own" is about the core blocks. The embed block runs what you embed in a sandboxed frame, and a block you write as a client component sends its own JavaScript.

## Documentation

- [Render the pages](https://nextlyhq.com/docs/page-builder#render-the-pages)
- [What reaches the browser](https://nextlyhq.com/docs/page-builder#what-reaches-the-browser)
- [Route options](https://nextlyhq.com/docs/page-builder/options)
- [Your own blocks](https://nextlyhq.com/docs/page-builder/contributed-blocks)
- [Custom CSS](https://nextlyhq.com/docs/page-builder/custom-css)
- [Block document format](https://nextlyhq.com/docs/api-reference/block-document-format)

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/plugin-page-builder`](https://www.npmjs.com/package/@nextlyhq/plugin-page-builder): the page builder plugin that stores the documents
- [`@nextlyhq/blocks-engine`](https://www.npmjs.com/package/@nextlyhq/blocks-engine): the document model it renders
- [`@nextlyhq/builder`](https://www.npmjs.com/package/@nextlyhq/builder): the editor

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
