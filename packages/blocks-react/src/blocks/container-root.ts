/**
 * Which element a container preset (Section, Box) renders as its root, for an
 * editor saying what the page will hold, such as whether an attribute a
 * search engine reads only on some elements will be read. Asked of the same
 * rule the render functions draw with.
 *
 * @module blocks/container-root
 */
import type { AnyBlockDefinition } from "@nextlyhq/blocks-engine";

import { isStretchedLinkContainer, rootTagOf } from "./container";

/**
 * The element a container preset renders its root as, from its stored props:
 * its tag, and `"div"` for a tag it may not render. A linked Box, Card or
 * Column keeps its tag too, with its link drawn inside it.
 *
 * @experimental
 */
export function containerRootTag(
  props: Readonly<Record<string, unknown>>
): string {
  return rootTagOf(props);
}

/**
 * Whether a block, by its definition and stored props, draws a stretched
 * link: a linked Box, Card or Column. The page's compile draws its Default
 * Position as Relative, and an editor asks this to say so, of the same rule.
 *
 * @experimental
 */
export function drawsStretchedLink(
  definition: AnyBlockDefinition | undefined,
  props: Readonly<Record<string, unknown>>
): boolean {
  return isStretchedLinkContainer(definition, props);
}
