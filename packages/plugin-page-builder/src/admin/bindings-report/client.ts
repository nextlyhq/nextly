"use client";

/**
 * The admin's read of the "Missing fields" report, and where each document
 * and binding opens in the editor.
 *
 * @module admin/bindings-report/client
 */
import { findNode } from "@nextlyhq/blocks-engine";
import { usePluginRoute, writePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import { useEffect } from "react";

import {
  BINDINGS_TO_FIX_ROUTE_PATH,
  type BindingsToFixItem,
  type BindingsToFixMeta,
  type BindingsToFixRow,
} from "../../bindings-report/contract";
import {
  PAGE_ACTIONS_ROUTE_PATH,
  type PageActionRequest,
  type PageActionResult,
} from "../../composition-actions-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../../library-contract";
import {
  blockAddress,
  documentBuilderPath,
  pickAddress,
  singleBuilderPath,
} from "../editor/mount/builder-address";

/** The route's answer. */
export interface BindingsToFixAnswer {
  readonly items: readonly BindingsToFixItem[];
  readonly meta: BindingsToFixMeta & {
    readonly total: number;
    readonly totalPages: number;
  };
}

/** Which part of the report to read. */
export interface BindingsToFixQuery {
  /** One document's part, by its key. */
  readonly document?: string;
  /** One place's documents: pages, components, patterns, layouts, entries, singles. */
  readonly place?: string;
  /** Which page of a hundred documents, from 1. */
  readonly page?: number;
}

/** How often the report is asked again while a check is still to finish. */
const CHECKING_POLL_MS = 10_000;

/**
 * The report as the signed-in person may see it, or the part `query` names.
 * Its counts are always of everything they may see. Kept for half a minute,
 * so a count shown on many screens is not asked again on each; asked again
 * every ten seconds while the check of every document has not finished, since
 * the route answers at once with what was stored and the check goes on.
 * Not asked at all while `enabled` is false.
 */
export function useBindingsToFix(
  query: BindingsToFixQuery = {},
  { enabled = true }: { readonly enabled?: boolean } = {}
): {
  readonly data: BindingsToFixAnswer | undefined;
  readonly pending: boolean;
  readonly error: unknown;
  readonly refetch: () => void;
} {
  const params = new URLSearchParams();
  if (query.document !== undefined) params.set("document", query.document);
  if (query.place !== undefined) params.set("place", query.place);
  if (query.page !== undefined && query.page > 1) {
    params.set("page", String(query.page));
  }
  const search = params.size === 0 ? "" : `?${params.toString()}`;
  const read = usePluginRoute<BindingsToFixAnswer>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: `${BINDINGS_TO_FIX_ROUTE_PATH}${search}`,
    enabled,
    staleTime: 30_000,
  });
  const meta = read.data?.meta;
  const unsettled =
    meta !== undefined && (meta.checkedAt === null || meta.checking);
  const { refetch } = read;
  useEffect(() => {
    // Only while the read is on: an unfinished scan kept in the cache must
    // not keep asking for a report nobody has open, and `refetch` asks even
    // a disabled read.
    if (!enabled || !unsettled) return undefined;
    const timer = setInterval(refetch, CHECKING_POLL_MS);
    return () => clearInterval(timer);
    // `refetch` is a new function each render, which an answer arriving
    // causes, so the timer restarts from each answer: ten seconds after it.
  }, [enabled, unsettled, refetch]);
  return read;
}

/** Whether every document has been checked against the schema as it is now. */
export function checkedNow(meta: BindingsToFixMeta): boolean {
  return meta.checkedAt !== null && !meta.checking;
}

/**
 * Where a binding opens in the editor: its document's builder, on the blocks
 * field it is in, with its block selected. A binding in the document's own
 * metadata opens the document with nothing selected; one in a page's Layout
 * region opens the component the region places, where it is edited; one in
 * another language than the default opens nowhere (`undefined`), since the
 * builder edits the default language only.
 */
export function editorAddressOf(
  item: Pick<BindingsToFixItem, "kind" | "slug" | "documentId">,
  row?: Pick<
    BindingsToFixRow,
    "nodeId" | "blocksField" | "opens" | "inAnotherLanguage"
  >
): string | undefined {
  if (row?.inAnotherLanguage === true) return undefined;
  if (row?.opens !== undefined) {
    return documentBuilderPath(row.opens.slug, row.opens.id);
  }
  const base =
    item.kind === "single"
      ? singleBuilderPath(item.slug)
      : documentBuilderPath(item.slug, item.documentId ?? "");
  const params = new URLSearchParams();
  if (row?.blocksField !== undefined && row.blocksField !== "") {
    params.set("field", row.blocksField);
  }
  const href = params.size === 0 ? base : `${base}?${params.toString()}`;
  return row === undefined || row.nodeId === ""
    ? href
    : blockAddress(href, row.nodeId);
}

/**
 * Where "Pick another field" opens: the binding's editor address, asking for
 * its setting's field picker on arrival. None where the editor opens at no
 * block of this document (the document's own metadata, a Layout region's
 * component, another language), nor at a component's placement, whose own
 * settings are not those of the block inside it the row names, nor where the
 * block no longer has the setting, so there is no picker to open.
 */
export function pickAddressOf(
  item: Pick<BindingsToFixItem, "kind" | "slug" | "documentId">,
  row: Pick<
    BindingsToFixRow,
    | "nodeId"
    | "blocksField"
    | "opens"
    | "component"
    | "inAnotherLanguage"
    | "prop"
    | "codes"
  >
): string | undefined {
  if (
    row.nodeId === "" ||
    row.opens !== undefined ||
    row.component !== undefined
  ) {
    return undefined;
  }
  if (row.codes.includes("binding-prop-missing")) return undefined;
  const href = editorAddressOf(item, row);
  return href === undefined ? undefined : pickAddress(href, row.prop);
}

/** What a row's Disconnect asks the page actions API to do. */
export type DisconnectRequest = Pick<PageActionRequest, "page" | "action">;

/**
 * What a row's Disconnect writes, or `undefined` where it offers none: only a
 * block a collection's document stores itself, in the default language. A
 * Single has no address the page actions API takes; a Layout region's block
 * and a block a component placement draws are stored in the component; the
 * editor edits only the default language; a blocks field inside a group
 * (`hero.body`) has no address there either, since the API takes a field of
 * the document itself; and where each entry or list item shows its own value,
 * nothing says whose to keep in its place.
 */
export function disconnectRequestOf(
  item: Pick<BindingsToFixItem, "kind" | "slug" | "documentId">,
  row: Pick<
    BindingsToFixRow,
    | "nodeId"
    | "prop"
    | "blocksField"
    | "opens"
    | "component"
    | "inAnotherLanguage"
    | "valueVaries"
  >
): DisconnectRequest | undefined {
  if (item.kind !== "collection" || item.documentId === undefined) {
    return undefined;
  }
  if (
    row.nodeId === "" ||
    row.opens !== undefined ||
    row.component !== undefined ||
    row.inAnotherLanguage === true ||
    row.valueVaries === true ||
    row.blocksField?.includes(".") === true
  ) {
    return undefined;
  }
  return {
    page: {
      collection: item.slug,
      id: item.documentId,
      ...(row.blocksField === undefined || row.blocksField === ""
        ? {}
        : { field: row.blocksField }),
    },
    action: { kind: "unbind-prop", nodeId: row.nodeId, prop: row.prop },
  };
}

/** The page actions API's answer, inside the mutation envelope. */
interface PageActionEnvelope {
  readonly message: string;
  readonly item: PageActionResult;
}

/** One call of the page actions API. */
async function pageAction(body: PageActionRequest): Promise<PageActionResult> {
  const answer = await writePluginRoute<PageActionEnvelope>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: PAGE_ACTIONS_ROUTE_PATH,
    body,
  });
  if (answer?.item === undefined) {
    throw new Error("The connection could not be removed.");
  }
  return answer.item;
}

/** Said where the site stores the connection again as the page is saved. */
const PUT_BACK =
  "Something on this site puts this connection back when the page is saved, so it wasn't removed.";

/**
 * Whether the connection is gone from the page as the API answers it. A
 * collection's own hook may store something other than what was asked, and
 * the API then still answers the write, with the page as it was stored and
 * without `unbound`; so the stored block is what is read, and an answer that
 * shows neither counts as not removed.
 */
function connectionGone(
  result: PageActionResult,
  { action }: DisconnectRequest
): boolean {
  if (result.unbound !== undefined) return true;
  if (action.kind !== "unbind-prop" || result.document === undefined) {
    return false;
  }
  const block = findNode(result.document.nodes, action.nodeId);
  return block?.bindings?.[action.prop] === undefined;
}

/**
 * Disconnects a row's binding, as the editor's Disconnect does, keeping what
 * visitors see in its place: a dry run first, then the write made only
 * against the page the dry run read (`expect`), so a page saved meanwhile is
 * refused rather than changed from an older plan. Answers why the connection
 * is still there (the site would refuse the write, or stores it again as the
 * page is saved), or `undefined` once it is gone; a refused write throws.
 */
export async function disconnectRow(
  request: DisconnectRequest
): Promise<string | undefined> {
  const planned = await pageAction({ ...request, dryRun: true });
  if (planned.refusals.length > 0) return planned.refusals.join(" ");
  // The dry run answers with the page as the site would store it, its hooks
  // run, so a connection it would keep is known before anything is written.
  if (!connectionGone(planned, request)) return PUT_BACK;
  const written = await pageAction({
    ...request,
    expect: planned.fingerprint,
  });
  return connectionGone(written, request) ? undefined : PUT_BACK;
}
