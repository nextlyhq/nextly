"use client";

/**
 * A new Collection list's two steps, drawn on the canvas over the list: which
 * entries it shows, then how they start out.
 *
 * - **Show entries from** offers one button per collection visitors can read
 *   (the host's list), and "More sources…" where the site registers custom
 *   sources, which are chosen in the panel.
 * - **"<Collection> · choose a starting layout"** offers three tiles, "Cards,
 *   3 across", "List rows" and "Titles only", and Skip, which sets the source
 *   and leaves an empty item to build.
 *
 * A layout fills the list at once (`planStartingList`): the source, the
 * item, already bound to each entry, and the layout's spacing, joined to the
 * list's insert as ONE step, so one undo takes the whole list away.
 * Escape on the first step leaves a blank list; on the second it goes back.
 * Both steps are a group named by their heading, and their buttons are
 * reached with Tab and the arrow keys.
 *
 * @module collection-list-picker
 */
import { findNode } from "@nextlyhq/blocks-engine";
import { Button, useIsomorphicLayoutEffect } from "@nextlyhq/ui";
import * as React from "react";

import type {
  ContentServices,
  LoopCollection,
} from "../inspector/content/content-services";
import { radioGroupStep } from "../shared/roving-radios";

import { isTextEntry } from "./canvas-escape";
import {
  planStartingList,
  type ItemSource,
  type StartingLayout,
} from "./collection-list-item";
import {
  deepActiveElement,
  isFormField,
  isHTMLElement,
  isIFrame,
  isSelect,
} from "./dom-kind";
import type { FirstAdd } from "./first-add";
import { CANVAS_FRAME_BOX_ATTRIBUTE } from "./geometry-dom";

/** The words the two steps use, in one place. */
const COLLECTION_PICKER_WORDS = {
  source: "Show entries from",
  moreSources: "More sources…",
  moreSourcesHint: "Choose a custom source in the panel.",
  loading: "Finding collections…",
  failed: "The collections couldn't be listed.",
  none: "No collection visitors can read.",
  layout: (label: string) => `${label} · choose a starting layout`,
  skip: "Skip",
  back: "Back",
  replaces:
    "Choosing one replaces the blocks already in this list's item. Skip keeps them.",
} as const;

/** The starting layouts, in the order offered, with their words. */
const STARTING_LAYOUTS: readonly {
  readonly key: StartingLayout;
  readonly label: string;
}[] = [
  { key: "cards", label: "Cards, 3 across" },
  { key: "rows", label: "List rows" },
  { key: "titles", label: "Titles only" },
];

/** What the picker reads from the host. */
export type CollectionPickerServices = Pick<
  ContentServices,
  "listLoopCollections" | "listCustomSources"
>;

/** A collection as the item rule reads it. */
function itemSourceOf(collection: LoopCollection): ItemSource {
  return {
    slug: collection.slug,
    ...(collection.titleField === undefined
      ? {}
      : { titleField: collection.titleField }),
    ...(collection.entriesHavePages === undefined
      ? {}
      : { entriesHavePages: collection.entriesHavePages }),
    // The sortable fields list a collection's timestamps where it keeps them.
    sortsByCreated: collection.fields.some(field => field.name === "createdAt"),
    readable: (collection.readable ?? []).map(field => ({
      name: field.name,
      type: field.type,
      ...(field.hasMany === undefined ? {} : { hasMany: field.hasMany }),
      ...(field.relationTo === undefined
        ? {}
        : { relationTo: field.relationTo }),
      ...(field.storage === undefined ? {} : { storage: field.storage }),
      ...(field.takesImages === undefined
        ? {}
        : { takesImages: field.takesImages }),
    })),
  };
}

/** The host's collections, as the first step lists them. */
type Listing =
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | {
      readonly kind: "ready";
      readonly collections: readonly LoopCollection[];
      readonly custom: boolean;
    };

/** The host's readable collections and whether it has custom sources. */
function useListing(services: CollectionPickerServices | undefined): Listing {
  const [listing, setListing] = React.useState<Listing>({ kind: "loading" });
  const list = services?.listLoopCollections;
  const custom = services?.listCustomSources;
  React.useEffect(() => {
    let live = true;
    if (list === undefined) {
      setListing({ kind: "failed" });
      return;
    }
    Promise.all([
      list(),
      custom === undefined ? Promise.resolve([]) : custom().catch(() => []),
    ]).then(
      ([collections, sources]) => {
        if (live) {
          setListing({
            kind: "ready",
            collections: [...collections].sort((a, b) =>
              a.label.localeCompare(b.label)
            ),
            custom: sources.length > 0,
          });
        }
      },
      () => {
        if (live) setListing({ kind: "failed" });
      }
    );
    return () => {
      live = false;
    };
  }, [list, custom]);
  return listing;
}

/** Arrow keys move between `buttons`, as a row of tiles is moved through. */
function arrowsBetween(
  event: React.KeyboardEvent,
  buttons: readonly (HTMLButtonElement | null)[],
  from: number
): void {
  const step = radioGroupStep(event.key);
  if (step === null || buttons.length === 0) return;
  event.preventDefault();
  const next = (from + step + buttons.length) % buttons.length;
  buttons[next]?.focus();
}

export interface CollectionListPickerProps {
  /** The list just added, or the selected list with no source. */
  readonly firstAdd: FirstAdd;
  /** The document the list is in, for the pick's write. */
  readonly document: Parameters<typeof planStartingList>[0];
  readonly services?: CollectionPickerServices | undefined;
  readonly onDone?: () => void;
}

/** Whether an element is a document's body or root: focus on nothing. */
function isPageRoot(element: Element): boolean {
  const doc = element.ownerDocument;
  return element === doc.body || element === doc.documentElement;
}

/**
 * Whether something takes typed text: a field, a select, a block's text
 * being edited in place, or a widget that says it is a text box.
 */
function takesText(element: Element): boolean {
  return (
    isTextEntry(element) ||
    isSelect(element) ||
    element.getAttribute("role") === "textbox"
  );
}

/** Where focus was as the picker opened, and what that control then held. */
interface OpenedOn {
  readonly element: Element | null;
  readonly held: string | null;
}

/** What a control holds: a field's value, or any other element's words. */
function heldBy(element: Element | null): string | null {
  if (element === null) return null;
  return isFormField(element) ? element.value : element.textContent;
}

/**
 * Whether the picker may take focus from where it is now: from nothing, from
 * inside itself, from the canvas's frame, or from the control it was opened
 * from while that control holds what it held then, as the Add panel's search
 * still does right after Enter added the list. Never from anything else that
 * takes typed text, the person's own typing included: a field in a panel, a
 * block's text on the canvas, or that same search typed in since. Their next
 * keys would go to the picker and the editor instead.
 */
function focusIsFree(picker: HTMLElement, openedOn: OpenedOn): boolean {
  const active = picker.ownerDocument.activeElement;
  if (active === null || isPageRoot(active) || picker.contains(active)) {
    return true;
  }
  if (active === openedOn.element && heldBy(active) === openedOn.held) {
    return true;
  }
  // Where the person types: inside the canvas's frame when focus has gone
  // into its page, where the editor's document names only the frame.
  const typing = deepActiveElement(picker.ownerDocument);
  if (typing !== null && takesText(typing)) return false;
  return (
    isIFrame(active) &&
    active.closest(`[${CANVAS_FRAME_BOX_ATTRIBUTE}]`) !== null
  );
}

/** The two steps over a list that has no source yet. */
export function CollectionListPicker({
  firstAdd,
  document,
  services,
  onDone,
}: CollectionListPickerProps): React.JSX.Element {
  const listing = useListing(services);
  const [source, setSource] = React.useState<LoopCollection | null>(null);
  const titleId = React.useId();
  const buttons = React.useRef<(HTMLButtonElement | null)[]>([]);
  const heading = React.useRef<HTMLParagraphElement | null>(null);

  // Where focus was as the picker opened, read before its first step is
  // focused: the control the list was added from. The picker is drawn over
  // the canvas in the editor's own document, which `globalThis` names here
  // because the page's document is a prop of the same name.
  const openedOn = React.useRef<OpenedOn>({ element: null, held: null });
  useIsomorphicLayoutEffect(() => {
    const element = globalThis.document.activeElement;
    openedOn.current = { element, held: heldBy(element) };
  }, []);

  // Each step starts with its first button focused, so the keyboard carries
  // on from a pick to the next step. Only while focus is still where the
  // picker found it: the collections may arrive after the person has gone on
  // to type in a field, and a focus moved from there would send their next
  // keys to the picker and the editor (Backspace deleting the new list).
  React.useEffect(() => {
    const first = buttons.current[0];
    // The step the button is in, each step being the picker's whole body.
    const picker = first?.closest(".nx-list-picker");
    if (
      first !== undefined &&
      first !== null &&
      isHTMLElement(picker) &&
      focusIsFree(picker, openedOn.current)
    ) {
      first.focus({ preventScroll: true });
    }
  }, [source, listing.kind]);

  const skip = (): void => {
    firstAdd.skip();
    onDone?.();
  };
  const pick = (layout: StartingLayout | "skip"): void => {
    if (source === null) return;
    const ops = planStartingList(
      document,
      firstAdd.nodeId,
      itemSourceOf(source),
      layout
    );
    if (ops === null) firstAdd.skip();
    else firstAdd.choose(ops);
    onDone?.();
  };

  buttons.current = [];
  const keep = (index: number) => (element: HTMLButtonElement | null) => {
    buttons.current[index] = element;
  };

  if (source !== null) {
    // A list whose item already holds blocks: a layout replaces them, so the
    // step says so before the pick rather than after it.
    const built =
      (findNode(document.nodes, firstAdd.nodeId)?.slots?.children?.length ??
        0) > 0;
    return (
      <div
        className="nx-first-add__body nx-list-picker"
        role="group"
        aria-labelledby={titleId}
        onKeyDown={event => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          setSource(null);
        }}
      >
        <p className="nx-first-add__title" id={titleId} ref={heading}>
          {COLLECTION_PICKER_WORDS.layout(source.label)}
        </p>
        <div className="nx-first-add__tiles nx-list-picker__layouts">
          {STARTING_LAYOUTS.map((layout, index) => (
            <button
              key={layout.key}
              ref={keep(index)}
              type="button"
              className="nx-list-picker__tile"
              data-layout={layout.key}
              tabIndex={index === 0 ? 0 : -1}
              onKeyDown={event =>
                arrowsBetween(event, buttons.current.slice(0, 3), index)
              }
              onClick={() => pick(layout.key)}
            >
              <LayoutGlyph layout={layout.key} />
              <span>{layout.label}</span>
            </button>
          ))}
        </div>
        {built ? (
          <p className="nx-list-picker__note">
            {COLLECTION_PICKER_WORDS.replaces}
          </p>
        ) : null}
        <div className="nx-list-picker__actions">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setSource(null)}
          >
            {COLLECTION_PICKER_WORDS.back}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="nx-first-add__skip"
            onClick={() => pick("skip")}
          >
            {COLLECTION_PICKER_WORDS.skip}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="nx-first-add__body nx-list-picker"
      role="group"
      aria-labelledby={titleId}
      aria-busy={listing.kind === "loading"}
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        skip();
      }}
    >
      <p className="nx-first-add__title" id={titleId}>
        {COLLECTION_PICKER_WORDS.source}
      </p>
      {listing.kind === "loading" ? (
        <p className="nx-list-picker__note" role="status">
          {COLLECTION_PICKER_WORDS.loading}
        </p>
      ) : listing.kind === "failed" ? (
        <p className="nx-list-picker__note" role="status">
          {COLLECTION_PICKER_WORDS.failed}
        </p>
      ) : (
        <>
          {listing.collections.length === 0 ? (
            <p className="nx-list-picker__note">
              {COLLECTION_PICKER_WORDS.none}
            </p>
          ) : (
            <div className="nx-list-picker__sources">
              {listing.collections.map((collection, index) => (
                <Button
                  key={collection.slug}
                  ref={keep(index)}
                  type="button"
                  size="sm"
                  variant="outline"
                  tabIndex={index === 0 ? 0 : -1}
                  onKeyDown={event =>
                    arrowsBetween(event, buttons.current, index)
                  }
                  onClick={() => setSource(collection)}
                >
                  {collection.label}
                </Button>
              ))}
            </div>
          )}
          {listing.custom ? (
            <p className="nx-list-picker__note">
              <span className="nx-list-picker__more">
                {COLLECTION_PICKER_WORDS.moreSources}
              </span>{" "}
              {COLLECTION_PICKER_WORDS.moreSourcesHint}
            </p>
          ) : null}
        </>
      )}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="nx-first-add__skip"
        onClick={skip}
      >
        {COLLECTION_PICKER_WORDS.skip}
      </Button>
    </div>
  );
}

/** A small drawing of each starting layout, in the tile. */
function LayoutGlyph({
  layout,
}: {
  readonly layout: StartingLayout;
}): React.JSX.Element {
  const box = { width: 72, height: 44 };
  return (
    <svg
      className="nx-list-picker__glyph"
      viewBox={`0 0 ${String(box.width)} ${String(box.height)}`}
      aria-hidden="true"
      focusable="false"
    >
      {layout === "cards"
        ? [0, 1, 2].map(column => (
            <g
              key={column}
              transform={`translate(${String(column * 24 + 2)} 4)`}
            >
              <rect
                width="20"
                height="12"
                rx="2"
                className="nx-list-picker__fill"
              />
              <rect y="15" width="16" height="3" rx="1" />
              <rect
                y="21"
                width="20"
                height="2"
                rx="1"
                className="nx-list-picker__faint"
              />
              <rect
                y="25"
                width="14"
                height="2"
                rx="1"
                className="nx-list-picker__faint"
              />
            </g>
          ))
        : layout === "rows"
          ? [0, 1, 2].map(row => (
              <g key={row} transform={`translate(4 ${String(row * 14 + 2)})`}>
                <rect
                  width="11"
                  height="11"
                  rx="2"
                  className="nx-list-picker__fill"
                />
                <rect x="15" y="1" width="30" height="3" rx="1" />
                <rect
                  x="15"
                  y="6"
                  width="46"
                  height="2"
                  rx="1"
                  className="nx-list-picker__faint"
                />
              </g>
            ))
          : [0, 1, 2, 3].map(row => (
              <rect
                key={row}
                x="4"
                y={String(row * 10 + 4)}
                width={String(40 + (row % 2) * 16)}
                height="4"
                rx="1"
              />
            ))}
    </svg>
  );
}
