"use client";

/**
 * Telling the author that the header (or footer) they just published now
 * shows on every page: "<Name> now shows on every page.", "Pages that chose a
 * different header keep theirs." and "Change in Settings".
 *
 * The fill happens on the server, after the publish commits, from whichever
 * screen published (`default-layout/first-fill-hook`). The screen asks for
 * what is waiting for its author once the component it shows is live, which
 * is right after a publish, and when the author opens a live component, so a
 * publish from the API is told the next time they are back. The server
 * answers each fill once, to its publisher only, so two tabs never both say
 * it and a later visit says nothing.
 *
 * Mounted by the component's own screens: the builder and the admin's form.
 * "Change in Settings" opens the site's Settings, where the default header
 * and footer are chosen, from either, for those who may choose them there.
 * Anyone else is told of the fill without it.
 *
 * @module admin/filled-default-notice
 */
import {
  navigateTo,
  useDocumentActions,
  useDocumentStatus,
  writePluginRoute,
  type DocumentSaveState,
} from "@nextlyhq/plugin-sdk/admin";
import { toast } from "@nextlyhq/ui";
import { useEffect, useRef } from "react";

import {
  CHANGE_IN_SETTINGS,
  FILL_NOTICES_ROUTE_PATH,
  fillDetail,
  fillHeadline,
  type FillNoticesResult,
} from "../default-layout/fill-notice-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { SETTINGS_PAGE_HREF } from "../overview/contract";

import { useMayManageSite } from "./may-manage-site";

/** Long enough to read both lines and reach the link. */
const FILL_NOTICE_MS = 12_000;

/**
 * Say each fill, with the link to the site's Settings, where the default
 * header and footer are changed, for someone who may change them there.
 */
export function showFillNotices(
  result: FillNoticesResult,
  mayManageSite: boolean
): void {
  for (const fill of result.fills) {
    toast.success(fillHeadline(fill), {
      description: fillDetail(fill),
      duration: FILL_NOTICE_MS,
      ...(mayManageSite
        ? {
            action: {
              label: CHANGE_IN_SETTINGS,
              onClick: () => navigateTo(SETTINGS_PAGE_HREF),
            },
          }
        : {}),
    });
  }
}

/**
 * Take the fills waiting for the signed-in author. Undefined when the ask
 * failed: nothing is said, and the fill itself has happened regardless.
 */
async function takeFillNotices(): Promise<FillNoticesResult | undefined> {
  try {
    const answer = await writePluginRoute<{ item?: FillNoticesResult }>({
      plugin: PAGE_BUILDER_PLUGIN_NAME,
      path: FILL_NOTICES_ROUTE_PATH,
      body: {},
    });
    return answer?.item;
  } catch {
    return undefined;
  }
}

/**
 * Ask for, and say, the fills waiting for the author once, right after a
 * component was published from a screen that is not its own: a header
 * published while it is edited in place, from the page it sits on.
 * `mayManageSite` is asked as the answer comes, so permissions arriving
 * meanwhile count.
 */
export async function sayFillNotices(
  mayManageSite: () => boolean
): Promise<void> {
  const result = await takeFillNotices();
  if (result !== undefined) showFillNotices(result, mayManageSite());
}

/**
 * Ask for, and say, the fills waiting for the author whenever the component
 * this screen shows is live with nothing unpublished and has just been
 * stored: on opening a live one, and right after each publish, including a
 * publish of changes to a component that was live already (marking a live
 * component "Use as: Header" and publishing it directly keeps it live
 * throughout, so only the store's time says a publish landed). Nothing for
 * any other kind of document.
 */
export function useFilledDefaultNotice(documentKind: string): void {
  const isComponent = documentKind === "component";
  const status = useDocumentStatus();
  const live =
    status !== null && status.status === "published" && !status.hasWorkingDraft;
  const stored = storedAtOf(useDocumentActions()?.saveState);
  // Read as the answer comes, so permissions arriving meanwhile count and
  // their arrival asks for nothing again.
  const mayManageSite = useMayManageSite();
  const mayManageNow = useRef(mayManageSite);
  mayManageNow.current = mayManageSite;
  useEffect(() => {
    if (!isComponent || !live) return;
    // Said even when this screen has closed by the time the answer comes:
    // the server answers a fill once, so one not said now is never said.
    void takeFillNotices().then(result => {
      if (result !== undefined) showFillNotices(result, mayManageNow.current);
    });
  }, [isComponent, live, stored]);
}

/** When the document was last stored, as a number a dependency compares. */
function storedAtOf(state: DocumentSaveState | undefined): number | null {
  return state?.kind === "saved" && state.at !== null
    ? state.at.getTime()
    : null;
}
