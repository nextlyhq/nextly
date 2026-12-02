/**
 * The header & footer set writes the builder makes, one function each:
 * rename a set and copy one (the Pages panel), and make a page its own
 * header, or take that back before the page is saved (a page's "Header &
 * footer" menu), through the plugin's routes.
 *
 * Each sends through `writePluginRoute`, so it carries the admin's session
 * and CSRF token and rejects with the admin's parsed error when core refuses
 * it, and each answers the set as written, from the mutation envelope.
 *
 * @module @nextlyhq/plugin-page-builder/admin/layout-writes-client
 */
import { writePluginRoute } from "@nextlyhq/plugin-sdk/admin";

import {
  LAYOUT_NEW_ROUTE_PATH,
  layoutDuplicatePath,
  layoutTitlePath,
  OWN_HEADER_START,
  type MadeOwnHeader,
  type NewLayoutBody,
  type WrittenLayout,
} from "../layout-writes-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";

import {
  checkComponentDelete,
  stepComponentDelete,
  underWay,
} from "./component-delete-client";

/** One write to a set route, answered by the set its envelope carries. */
async function writeLayout(
  method: "POST" | "PATCH",
  path: string,
  body?: { title: string } | NewLayoutBody
): Promise<WrittenLayout> {
  const answer = await writePluginRoute<{ item?: WrittenLayout }>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path,
    method,
    ...(body === undefined ? {} : { body }),
  });
  if (answer?.item === undefined) {
    throw new Error(
      "The header & footer could not be saved: the answer held no header & footer."
    );
  }
  return answer.item;
}

/** Give the set a new title, and change nothing else. */
export function renameLayout(
  id: string,
  title: string
): Promise<WrittenLayout> {
  return writeLayout("PATCH", layoutTitlePath(id), { title });
}

/** Copy the set as a draft titled "Copy of" its title. */
export function duplicateLayout(id: string): Promise<WrittenLayout> {
  return writeLayout("POST", layoutDuplicatePath(id));
}

/**
 * Make the page titled `pageTitle` its own header & footer: a copy of the
 * site header, with the site's footer, published but named by no page until
 * the page is saved choosing it. The server checks the caller's rights first
 * and makes all of it or none.
 */
export async function makeOwnHeader(pageTitle: string): Promise<MadeOwnHeader> {
  const made = await writeLayout("POST", LAYOUT_NEW_ROUTE_PATH, {
    title: pageTitle,
    start: OWN_HEADER_START,
  });
  const header = (made as Partial<MadeOwnHeader>).header;
  if (header === undefined) {
    throw new Error(
      "The header & footer could not be made: the answer held no header."
    );
  }
  return { ...made, header };
}

/**
 * A runaway guard on the copied header's delete, not a size: each step
 * walks a slice of the site's documents, so a large site takes hundreds.
 */
const DELETE_STEPS = 5000;

/** How many slices of the site's documents the check reads, at most. */
const CHECK_SLICES = 20;

/**
 * What taking back a page's own header & footer did with its copied header:
 * deleted it; kept it, unused, where its delete was refused before it
 * started; kept it because something else places it now; kept it because
 * whether anything does could not be checked; or started its delete and
 * could not carry it to its end, so the author's own delete stays open, to
 * finish from Components.
 */
export type OwnHeaderUndone =
  | "gone"
  | "kept"
  | "in-use"
  | "unchecked"
  | "unfinished";

/**
 * Whether anything places component `id`, by the delete's own dry run read
 * to its end: "none" only on an answer that nothing does; "placed" on an
 * answer that names a use (a use found, or a refusal, which is always about
 * a document that uses it); "unknown" where the read fails, stops short or
 * meets somebody else's delete.
 */
async function placesOf(id: string): Promise<"none" | "placed" | "unknown"> {
  let after: string | null = null;
  for (let slice = 0; slice < CHECK_SLICES; slice += 1) {
    const call = await checkComponentDelete(id, after);
    if (call.kind !== "answer") return "unknown";
    const { status } = call.result;
    if (status === "none") return "none";
    if (status === "used" || status === "refused") return "placed";
    if (status !== "counting") return "unknown";
    after = call.result.plan?.next ?? null;
    if (after === null) return "unknown";
  }
  return "unknown";
}

/**
 * Take back a page's own header & footer made by `makeOwnHeader`, before
 * the page is saved: the set is deleted, as the caller, and then its copied
 * header, only while nothing places it. The copy was handed to the author,
 * who may have placed it elsewhere since; the delete would turn those
 * copies into plain blocks, which an Undo of this page's choice must not.
 * Each write is judged by the set's and the component's own rules.
 */
export async function undoOwnHeader(
  made: MadeOwnHeader
): Promise<OwnHeaderUndone> {
  await writePluginRoute({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: `/layouts/${encodeURIComponent(made.id)}/remove`,
    body: { action: "delete" },
  });
  const places = await placesOf(made.header.id);
  if (places === "placed") return "in-use";
  if (places === "unknown") return "unchecked";
  // Carried on to its end: a delete left under way holds the component's
  // fence, so it is never reported as simply kept.
  let started = false;
  for (let step = 0; step < DELETE_STEPS; step += 1) {
    const call = await stepComponentDelete(made.header.id);
    if (call.kind !== "answer") return started ? "unfinished" : "kept";
    if (!underWay(call.result)) {
      return call.result.status === "done" ? "gone" : "kept";
    }
    started = true;
  }
  return "unfinished";
}
