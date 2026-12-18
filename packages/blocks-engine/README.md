# @nextlyhq/blocks-engine

The page builder's document model, validation, edit operations and style compiler for [Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.

A page builder page is stored as a block document: plain JSON with a `formatVersion`, a `kind` and a tree of `nodes`. This package reads, checks and changes those documents, and compiles their styles to CSS. It imports no React, no Next.js and no Nextly runtime, so it runs in Node scripts, edge runtimes and browsers alike.

## Install

Most projects get it through `@nextlyhq/plugin-page-builder` and never install it. Install it when you write code against stored documents yourself, such as a migration or your own tooling:

```bash
npm install --save-exact @nextlyhq/blocks-engine@alpha
```

Keep it on the same version as your other Nextly packages.

## Usage

Read a page's `content` (through the REST or Direct API), walk it, and change one block:

```ts
import {
  applyOps,
  walkNodes,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";

// The page's `content`, from your last read of it.
declare const content: BlockDocument;

// Count the block types the page uses.
const types = new Map<string, number>();
walkNodes(content.nodes, node => {
  types.set(node.type, (types.get(node.type) ?? 0) + 1);
});

// Give one block its own CSS classes. Edits address a block by id and return a new document.
const { document } = applyOps(content, [
  { kind: "update", id: "<block id>", patch: { cssClasses: "promo" } },
]);
```

Save `document` back as the page's `content`. The save checks the whole page again, whatever wrote it.

## Before you use it

- **Check documents you did not write.** Use `parseBlockDocument` from `nextly` on outside input: it bounds nesting depth and node count before parsing, so a hostile or broken document comes back invalid rather than exhausting the process.
- **Site data is passed in, never read.** Breakpoints, design tokens and shared classes come from the caller's context. Without a lookup, token and class names go unchecked. With one, an unknown name is a warning, never an error, so renaming a token never makes stored pages unpublishable.
- **The format is versioned.** Each document carries its `formatVersion`. The [format reference](https://nextlyhq.com/docs/api-reference/block-document-format#what-is-frozen-and-what-may-still-change) says which parts are frozen and which may still change.

## Documentation

- [Block document format](https://nextlyhq.com/docs/api-reference/block-document-format): the envelope, nodes, bindings, styles, and what is frozen
- [Compose through the API](https://nextlyhq.com/docs/page-builder/compose-through-the-api): changing pages with edit operations
- [The override contract](https://github.com/nextlyhq/nextly/blob/main/packages/blocks-engine/docs/override-contract.md): the specificity of the CSS the builder writes, and how to override it

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/blocks-react`](https://www.npmjs.com/package/@nextlyhq/blocks-react): renders these documents
- [`@nextlyhq/plugin-page-builder`](https://www.npmjs.com/package/@nextlyhq/plugin-page-builder): the plugin that stores them
- [`@nextlyhq/builder`](https://www.npmjs.com/package/@nextlyhq/builder): the editor that produces them

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
