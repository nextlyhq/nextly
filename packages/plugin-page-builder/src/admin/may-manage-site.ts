"use client";

/**
 * Whether the signed-in person may manage the site, as a link to what only
 * such a person may change there asks: the site's header and footer, on
 * Settings' General tab. Nothing is offered until their permissions are known,
 * so a link appears once it may be used and is never taken away again.
 *
 * It decides what is offered alone: the page and each of its writes ask the
 * permission themselves.
 *
 * @module admin/may-manage-site
 */
import { useCan } from "@nextlyhq/plugin-sdk/client";

export function useMayManageSite(): boolean {
  return useCan("manage-page-builder-site");
}
