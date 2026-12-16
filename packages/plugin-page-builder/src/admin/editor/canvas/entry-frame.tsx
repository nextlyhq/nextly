"use client";

/**
 * The shared frame the page editor draws around an entry's own design: the
 * published design the site draws the entry inside, cut where the design
 * goes, with "Edit frame" for someone who may change it.
 *
 * Read through the entry designs lookup with its frame (`meta.frame`), which
 * resolves the design exactly as the site's content route does, so the
 * editor shows what visitors get around the entry and nothing else. Asked
 * again whenever the author comes back to the tab, so a frame published in
 * another tab (where "Edit frame" opens it) is drawn on return.
 *
 * Only an entry's own page is framed: a template, a component, a section and
 * a header or footer are never drawn inside one.
 *
 * @experimental Settles when collection templates ship.
 * @module admin/editor/canvas/entry-frame
 */
import type {
  BlockDocument,
  DefinitionsById,
  DocumentKind,
} from "@nextlyhq/blocks-engine";
import {
  EntryFrameContext,
  type CanvasEntryFrame,
} from "@nextlyhq/builder/shell";
import { useDocumentLocale, usePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import { useCan } from "@nextlyhq/plugin-sdk/client";
import { useContext, useMemo, type ReactNode } from "react";

import { PAGE_BUILDER_PLUGIN_NAME } from "../../../library-contract";
import {
  entryFramePath,
  type EntryDesignsResponse,
  type EntryFrame,
} from "../../../templates/entry-designs-contract";
import {
  entryFrameParts,
  frameDocumentOf,
} from "../../../templates/entry-frame";
import { builderHref } from "../../entry-designs-client";
import { useRefreshOnReturn } from "../../refresh-on-return";
import { UsageHereField } from "../design/usage-here";

import { useCanvasEntryIdentity } from "./canvas-entry";

/** The frame's words, spelled once for the canvas and its tests. */
export const ENTRY_FRAME_WORDS = {
  tag: (title: string) => `Shared frame · ${title}`,
  label: (title: string) =>
    `Shared frame from ${title}, drawn around this design on the site. It isn't edited here.`,
  notPlaced:
    "This frame has no Entry content block for this design, so visitors see the frame without it.",
  edit: "Edit frame",
  editHint: "Opens the frame in a new tab",
} as const;

/** What the frame of the open document is drawn from, beside the read. */
export interface EntryFrameInputs {
  /** The open document's kind: only a page is an entry's own design. */
  readonly kind: DocumentKind;
}

/**
 * The frame the canvas draws around the open entry's design, or undefined
 * where there is none: no frame published, not an entry's own page, an entry
 * not saved yet, or a caller the lookup answers nothing for.
 */
export function useEntryFrame({
  kind,
}: EntryFrameInputs): CanvasEntryFrame | undefined {
  const identity = useCanvasEntryIdentity();
  const field = useContext(UsageHereField);
  // Read in the language being edited, as the site draws that language's
  // page with that language's frame.
  const locale = useDocumentLocale()?.code ?? undefined;
  const collection =
    identity?.kind === "collection" ? identity.slug : undefined;
  const entry = identity?.documentId;
  const asked =
    kind === "page" &&
    collection !== undefined &&
    entry !== undefined &&
    entry !== "" &&
    field !== undefined;
  const read = usePluginRoute<EntryDesignsResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: asked ? entryFramePath(collection, entry, locale) : "",
    enabled: asked,
    staleTime: 0,
  });
  useRefreshOnReturn(asked, read.refetch);
  const frame = asked ? (read.data?.meta.frame ?? null) : null;
  const templates = read.data?.meta.templatesCollection;
  // A hint for the button alone: the frame's save is judged on the server.
  const mayEdit =
    useCan(`update-${templates ?? ""}`) && templates !== undefined;
  return useMemo(
    () =>
      frame === null || field === undefined || templates === undefined
        ? undefined
        : canvasFrameOf(
            frame,
            field,
            mayEdit
              ? () => openInNewTab(builderHref(templates, frame.id))
              : undefined
          ),
    [frame, field, templates, mayEdit]
  );
}

/** A document drawn around the page, as the canvas's bindings are asked of it. */
interface DrawnAround {
  readonly document: BlockDocument;
  readonly definitions?: DefinitionsById;
}

/**
 * `regions` with the open entry's frame parts after them: the documents the
 * canvas draws around the page, which its bindings are asked of. The same
 * read as the frame drawn (one request, shared by its path), so a binding in
 * the frame is filled from the entry as on the published page.
 */
export function useFramedRegions(
  regions: readonly DrawnAround[],
  kind: DocumentKind
): readonly DrawnAround[] {
  const frame = useEntryFrame({ kind });
  return useMemo(() => {
    if (frame === undefined) return regions;
    const parts = [frame.before, frame.after].flatMap(document =>
      document === undefined
        ? []
        : [
            {
              document,
              ...(frame.definitions === undefined
                ? {}
                : { definitions: frame.definitions }),
            },
          ]
    );
    return [...regions, ...parts];
  }, [regions, frame]);
}

/**
 * The frame, read where the canvas is drawn and handed to the canvas inside:
 * a component, so the read's hooks run in one, for a canvas drawn by a plain
 * function.
 */
export function EntryFramed({
  children,
  ...inputs
}: EntryFrameInputs & { readonly children: ReactNode }): React.JSX.Element {
  return (
    <EntryFrameContext.Provider value={useEntryFrame(inputs)}>
      {children}
    </EntryFrameContext.Provider>
  );
}

/**
 * The canvas's frame from the read's: cut where the site draws `field`, with
 * its words, or undefined where it draws nothing at all.
 */
function canvasFrameOf(
  frame: EntryFrame,
  field: string,
  edit: (() => void) | undefined
): CanvasEntryFrame | undefined {
  const parts = entryFrameParts(frame.document, field);
  if (parts.before === null && parts.after === null) return undefined;
  return {
    ...(parts.before === null ? {} : { before: parts.before }),
    ...(parts.after === null ? {} : { after: parts.after }),
    // Its components drawn as visitors get them: the published definitions
    // the read answered, never the editor's own, which hold drafts.
    definitions: publishedDefinitionsMap(frame.definitions),
    tag: ENTRY_FRAME_WORDS.tag(frame.title),
    label: ENTRY_FRAME_WORDS.label(frame.title),
    ...(parts.placed ? {} : { note: ENTRY_FRAME_WORDS.notPlaced }),
    ...(edit === undefined
      ? {}
      : {
          edit: {
            text: ENTRY_FRAME_WORDS.edit,
            hint: ENTRY_FRAME_WORDS.editHint,
            onEdit: edit,
          },
        }),
  };
}

/** The read's published definitions by id, as the renderer takes them. */
function publishedDefinitionsMap(
  definitions: EntryFrame["definitions"]
): DefinitionsById {
  const found = new Map<string, BlockDocument>();
  for (const [id, document] of Object.entries(definitions ?? {})) {
    const read = frameDocumentOf(document);
    if (read !== null) found.set(id, read);
  }
  return found;
}

/** Open an admin address in a new tab, the entry's own work left in place. */
function openInNewTab(href: string): void {
  window.open(href, "_blank", "noopener");
}
