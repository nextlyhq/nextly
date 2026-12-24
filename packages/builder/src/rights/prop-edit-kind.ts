/**
 * What kinds of change writing a block's declared props are, read from the
 * one classifier the server judges a page write by (`pageEditKinds`). A
 * block's own inspector may write any prop its block declares, so it is held
 * for a person only where they may make none of those kinds, never stricter
 * than a save: a Style-tab prop is layout, any other words.
 *
 * @module rights/prop-edit-kind
 */
import {
  getBlock,
  pageEditKinds,
  type BlockDocument,
  type PageEditKind,
} from "@nextlyhq/blocks-engine";

/** One block of `type`, with `props`. */
function pageWith(type: string, props: Record<string, unknown>): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [{ id: "declared", type, version: 1, props }],
  };
}

const KINDS = new WeakMap<object, ReadonlySet<PageEditKind>>();

/**
 * The kinds of change writing each prop the block of `type` declares is, or
 * none for a block not registered or declaring none. Asked with a CSS-wide
 * keyword, which no prop counts as typed in place of a named value.
 */
export function declaredPropKinds(type: string): ReadonlySet<PageEditKind> {
  const definition = getBlock(type);
  if (definition === undefined) return new Set();
  const known = KINDS.get(definition);
  if (known !== undefined) return known;
  const written = Object.fromEntries(
    Object.keys(definition.props ?? {}).map(prop => [prop, "inherit"])
  );
  const kinds = pageEditKinds(pageWith(type, written), [pageWith(type, {})], {
    definitions: { get: () => definition },
  });
  KINDS.set(definition, kinds);
  return kinds;
}
