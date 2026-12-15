"use client";

/**
 * A "Missing fields" row's Disconnect: what it asks the page actions API to
 * do, and the dry run and write that do it.
 *
 * Apart from the report's read (`client`), which the dashboard's card and
 * the panel's chip load on every admin screen: this reads the page the API
 * answers with through the block engine, which only the report's own page
 * needs, so the engine stays off every other screen.
 *
 * @module admin/bindings-report/disconnect
 */
import { findNode } from "@nextlyhq/blocks-engine";
import { writePluginRoute } from "@nextlyhq/plugin-sdk/admin";

import type {
  BindingsToFixItem,
  BindingsToFixRow,
} from "../../bindings-report/contract";
import {
  PAGE_ACTIONS_ROUTE_PATH,
  type PageActionRequest,
  type PageActionResult,
} from "../../composition-actions-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../../library-contract";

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
