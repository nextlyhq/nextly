/**
 * A composition drawn as the page draws it, for the judgements that compare
 * what a lock protects: with the site's styles wherever a component the
 * composition places has a block style property, so a copy, or a variant it
 * wears, is judged in the block style it shows.
 *
 * @module fields/composed-as-drawn
 */
import type {
  BlockDocument,
  NamedClass,
  WorkAllowance,
} from "@nextlyhq/blocks-engine";

import {
  composeWithReads,
  holdsStyleProperty,
  type BoundedReader,
  type HeldLibrary,
  type ReadComposition,
} from "../composition-reading";

import type { CompositionSetup } from "./blocks-composition-setup";

/**
 * The site's styles, where a component the library holds has a style
 * property: what composing it as the page draws it needs. Read only then.
 */
export async function stylesFor(
  library: HeldLibrary,
  setup: CompositionSetup
): Promise<readonly NamedClass[] | undefined> {
  return holdsStyleProperty(library.held.values())
    ? (await setup.siteDefinitions?.())?.classes
    : undefined;
}

/**
 * `host` composed as the page draws it: with the site's styles where a
 * component it places has a style property, so every lock and placement
 * judged over it sees the block style a copy wears. Composed once more only
 * then, the definitions already read.
 */
export async function composedAsDrawn(args: {
  host: BlockDocument;
  library: HeldLibrary;
  read: BoundedReader;
  setup: CompositionSetup;
  work: WorkAllowance;
}): Promise<{
  composed: ReadComposition;
  namedClasses: readonly NamedClass[] | undefined;
}> {
  const base = {
    host: args.host,
    library: args.library,
    read: args.read,
    limits: args.setup.limits,
    work: args.work,
  };
  const first = await composeWithReads(base);
  const namedClasses = await stylesFor(args.library, args.setup);
  if (namedClasses === undefined) return { composed: first, namedClasses };
  return {
    composed: await composeWithReads({ ...base, namedClasses }),
    namedClasses,
  };
}
