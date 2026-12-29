/**
 * Keeps the settings of an image wherever a new text puts it.
 *
 * Blocks and lines are aligned with the stored ones they stand for (`carry-over.ts`), so an image that
 * went from one to another has no counterpart there: one that stood alone and has words beside it now,
 * two that came into one line, one that moved to another paragraph. It is still the same picture, so
 * its size stays with it. Asked last, when every image that has a counterpart has its settings.
 *
 * @module domains/rich-text/place-images
 */

import type { RichTextNode } from "@nextlyhq/blocks-engine";
import { isPlainRecord } from "@nextlyhq/blocks-engine/format";

import type { LossCount } from "./looks";

/** An image, and where it stands among its siblings. */
interface ImagePlace {
  readonly image: RichTextNode;
  readonly siblings: readonly RichTextNode[];
  readonly at: number;
}

/** All that the Markdown of an image says, equal for equal ones. */
export const imageKey = ({
  src,
  altText,
  title,
  caption,
}: RichTextNode): string =>
  JSON.stringify([src, altText || "", title || "", caption || ""]);

/** The images of a document in their order, without those of `kept` nodes, which are never opened. */
export function imagesIn(
  nodes: readonly RichTextNode[],
  kept: ReadonlySet<unknown>
): ImagePlace[] {
  const found: ImagePlace[] = [];
  const stack: ImagePlace[] = [];
  const open = (siblings: readonly RichTextNode[]): void => {
    for (let at = siblings.length - 1; at >= 0; at -= 1) {
      const image = siblings[at];
      if (image) stack.push({ image, siblings, at });
    }
  };
  open(nodes);
  for (let place = stack.pop(); place; place = stack.pop()) {
    const { image: node } = place;
    if (!isPlainRecord(node) || kept.has(node)) continue;
    if (node.type === "image") found.push(place);
    else if (Array.isArray(node.children)) open(node.children);
  }
  return found;
}

/**
 * Gives each image that is only in the new text the settings of a stored one of its address that has
 * no place yet: one whose words are the same first, then any, in their order.
 *
 * @param children - the new document's, where the images are put in place: only nodes made for it hold
 *   an image that was read, so no stored one is written to
 * @param images - `stored` and `read`: the images of the stored document and of the one read from
 *   Markdown; `placed`: the stored ones whose settings are in the new document already
 * @param continued - a stored image with what the new text says of it
 */
export function placeImages(
  children: readonly RichTextNode[],
  images: {
    readonly stored: readonly ImagePlace[];
    readonly read: readonly ImagePlace[];
    readonly placed: ReadonlySet<unknown>;
  },
  kept: ReadonlySet<unknown>,
  continued: (stored: RichTextNode, read: RichTextNode) => RichTextNode,
  losses: LossCount
): void {
  if (images.stored.length === 0) return;
  const now = imagesIn(children, kept);
  const taken = new Set<unknown>([
    ...images.placed,
    ...now.map(({ image }) => image),
  ]);
  const read = new Set(images.read.map(({ image }) => image));
  const isOpen = ({ image, siblings, at }: ImagePlace): boolean =>
    read.has(image) && siblings[at] === image;
  for (const keyOf of [imageKey, ({ src }: RichTextNode) => String(src)]) {
    const free = freeImages(images.stored, taken, keyOf);
    for (const place of now.filter(isOpen)) {
      const stored = free.get(keyOf(place.image))?.pop();
      if (!stored) continue;
      taken.add(stored);
      losses.takeBack(stored);
      const image = continued(stored, place.image);
      (place.siblings as RichTextNode[])[place.at] = image;
    }
  }
}

/** The stored images that have no place yet, by their key, the last first. */
function freeImages(
  stored: readonly ImagePlace[],
  taken: ReadonlySet<unknown>,
  keyOf: (image: RichTextNode) => string
): Map<string, RichTextNode[]> {
  const free = new Map<string, RichTextNode[]>();
  for (const { image } of [...stored].reverse()) {
    if (taken.has(image)) continue;
    const key = keyOf(image);
    const same = free.get(key);
    if (same) same.push(image);
    else free.set(key, [image]);
  }
  return free;
}
