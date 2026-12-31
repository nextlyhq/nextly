/**
 * What kind of change setting a style property to a value of the author's own
 * is, read from the one classifier the server judges a page write by
 * (`pageEditKinds`), so a style control is held exactly where a save would be
 * refused.
 *
 * Asked with a CSS-wide keyword, which no property counts as typed in place
 * of a named value: the answer is the kind the property's group asks for
 * ("layout" for spacing, layout, size, position and container settings,
 * "content" for the rest). Picking one of the site's named values is always
 * words ("content"), whatever the property, which the classifier says too.
 *
 * @module rights/style-edit-kind
 */
import {
  pageEditKinds,
  type BlockDocument,
  type PageEditDefinitions,
  type PageEditKind,
} from "@nextlyhq/blocks-engine";

import { ROLE_RIGHT_WORDS } from "../glossary/words";

import type { EditorAllowedEdits } from "./editor-rights";

/** No block definitions: a style change reads no prop declarations. */
const NO_DEFINITIONS: PageEditDefinitions = { get: () => undefined };

/** A page holding one block whose styles set `property` to `value`, or nothing. */
function pageWith(property: string, value: unknown): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "styled",
        type: "core/text",
        version: 1,
        props: {},
        ...(value === undefined
          ? {}
          : { styles: { default: { base: { [property]: value } } } }),
      },
    ],
  } as BlockDocument;
}

const KINDS = new Map<string, PageEditKind>();

/**
 * The kind of change setting `property` to a value of the author's own is,
 * other than a named one: `layout` or `content`, as the server reads it.
 */
export function ownValueStyleKind(property: string): PageEditKind {
  const known = KINDS.get(property);
  if (known !== undefined) return known;
  const kinds = pageEditKinds(
    pageWith(property, "inherit"),
    [pageWith(property, undefined)],
    { definitions: NO_DEFINITIONS }
  );
  const kind = kinds.has("layout") ? "layout" : "content";
  KINDS.set(property, kind);
  return kind;
}

/**
 * Why a style section of `properties` is held for the person, or `undefined`
 * where they may set some of it. Picking a named value is words, so a person
 * who may change words can always pick one; without words, a property is
 * held when its own values are also a kind they may not make.
 */
export function styleSectionHeldForRole(
  allowed: EditorAllowedEdits,
  properties: readonly string[]
): string | undefined {
  if (allowed === undefined || allowed.has("content")) return undefined;
  const none = properties.every(
    property => !allowed.has(ownValueStyleKind(property))
  );
  return none ? ROLE_RIGHT_WORDS.content : undefined;
}
