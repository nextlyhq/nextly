/**
 * The Content panel's Views open pages of their own: each address resolves to
 * its View, a signed-in screen in the Content section, never to Page Not
 * Found. Scheduled lists what releases will do, so it asks the releases list's
 * own grants; the others list only what the reader may read and ask none.
 */
import { describe, expect, it } from "vitest";

import { RELEASE_SECTION_PERMISSIONS } from "@admin/constants/navigation";
import { ROUTES } from "@admin/constants/routes";
import { resolveRoute } from "@admin/lib/routing";

describe("the Views' routes", () => {
  it.each([
    [ROUTES.CONTENT_RECENT, "Recently edited"],
    [ROUTES.CONTENT_DRAFTS, "Drafts"],
    [ROUTES.CONTENT_SCHEDULED, "Scheduled"],
  ])("resolves %s to its View", (path, screenName) => {
    const route = resolveRoute(path, "");

    expect(route.screenName).toBe(screenName);
    expect(route.routeType).toBe("private");
    expect(route.section).toBe("collections");
  });

  it("asks the releases list's grants for Scheduled alone", () => {
    expect(
      resolveRoute(ROUTES.CONTENT_SCHEDULED, "").requiredPermission
    ).toEqual(RELEASE_SECTION_PERMISSIONS);
    expect(
      resolveRoute(ROUTES.CONTENT_RECENT, "").requiredPermission
    ).toBeUndefined();
    expect(
      resolveRoute(ROUTES.CONTENT_DRAFTS, "").requiredPermission
    ).toBeUndefined();
  });
});
