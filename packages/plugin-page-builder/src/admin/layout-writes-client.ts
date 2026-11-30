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

import { stepComponentDelete, underWay } from "./component-delete-client";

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

/** How many steps the copied header's delete is carried on for, at most. */
const DELETE_STEPS = 20;

/**
 * Take back a page's own header & footer made by `makeOwnHeader`, before
 * the page is saved: the set is deleted, as the caller, and then its copied
 * header. Each write is judged by the set's and the component's own rules.
 *
 * @returns whether the copied header went too; a set deleted but a header
 *   refused leaves the header in Components, unused, which the caller says.
 */
export async function undoOwnHeader(made: MadeOwnHeader): Promise<boolean> {
  await writePluginRoute({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: `/layouts/${encodeURIComponent(made.id)}/remove`,
    body: { action: "delete" },
  });
  for (let step = 0; step < DELETE_STEPS; step += 1) {
    const call = await stepComponentDelete(made.header.id);
    if (call.kind !== "answer") return false;
    if (!underWay(call.result)) return call.result.status === "done";
  }
  return false;
}
