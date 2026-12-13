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

Page builder: a linked Box, Card or Column keeps its own tag, and its buttons and links keep their own destinations.

- **Published markup changes for every linked Box and Card.** A linked container used to become the link itself: its root was an `<a>`, a Card lost its `article`, and a screen reader read everything inside as one long link. Now the container keeps its own tag (`div`, `article`, `aside`, `section`) and holds one real link, first inside it, which a small stylesheet lays over the whole container (`data-nx-linked` on the container, `data-nx-stretched-link` on the link). The link is out of the flow, so the container's blocks are laid out as before. A click anywhere on it still follows the link, with no script, and nothing is migrated: stored values are unchanged. A linked Column now draws its link the same way.
  - Before: `<a class="nx-pb-… nx-bt-core--card" href="/pricing">…</a>`
  - After: `<article class="nx-pb-… nx-bt-core--card" data-nx-linked=""><a href="/pricing" data-nx-stretched-link=""><span>Pricing plans</span></a>…</article>`
  - Text inside a linked container no longer wears the site's link styles, because it is no longer inside the link. A site whose own CSS styles `a.nx-…` containers will notice.
- **Buttons, links, enlarging pictures and inner linked boxes may sit inside a linked container**, each drawn above the link so it keeps its own destination: a pricing card opens /pricing, and its "Start free trial" button opens /signup. Pages that held a Button inside a linked Box, which the editor repaired or refused before, are now valid. A block inside with an effect that makes a layer of its own (an opacity, a transform) keeps its buttons working, and its own area stops following the container's link.
- **The link's name is short.** A screen reader reads the "Screen reader label" where set, else the first heading inside (in a Collection list, the words each entry fills in), else the linked page's or entry's title, else the address. The title is read only where it names the link, and not inside a Collection list, where the address names it instead. The label is read aloud now, so its "Saved now" note is gone, and a Column's Link says "Visitors can click anywhere on the column." like a Box's and a Card's. Where neither a label nor a heading names the link, the Link section says "Add link text so screen readers can name this link." and Page checks list the block.
- **A linked Heading inside a linked container is refused**, with "A linked heading can't sit in a linked card." and one button, "Use this heading's link for the card", which moves the heading's link to the container and clears it from the heading, as one edit Undo reverses. A saved page whose linked Column held a linked Heading (stored before a Column drew its link) now shows that as a placement break, with the usual repair offer.
- The keyboard meets one stop for the container's link, with a focus ring round the whole container, and one for each control inside it.
- "Keep out of search previews" now takes effect on a linked Box or Card: its root is a `div` or `section` again, which Google reads the mark on.
- The editor's canvas draws linked containers without the link, so a click inside one still selects the block under the pointer. A preview of a working draft draws the link, as the published page does.
- API (`@experimental`):
  - `@nextlyhq/blocks-engine`: the content kind `linked-heading` joins `CONTENT_KINDS`. Code that switches over `ContentKind` must handle it.
  - `@nextlyhq/blocks-react`: `containerRootTag(props)` drops its `linkable` parameter, since a linked container's root is its own tag. `stretchedLinkName` and `writtenLinkName` say what a linked container's link is named.
  - `@nextlyhq/builder`: `onPlacementRefused` is also handed the refused edit (`RefusedEdit`), and `headingLinkMove` builds the edit that uses a heading's link for its container.
