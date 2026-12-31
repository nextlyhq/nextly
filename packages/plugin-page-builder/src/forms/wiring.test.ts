/**
 * How the plugin offers the form receiver: one public POST route, the send
 * limit it counts under, and the `forms` service.
 */
import { describe, expect, it } from "vitest";

import { pageBuilder } from "../plugin";
import { siteFontsStylesheetRoute } from "../site-fonts/stylesheet";

import {
  EDITOR_FORM_ROUTE_PATH,
  EDITOR_FORMS_ROUTE_PATH,
} from "./editor-forms-contract";
import { FORM_SERVICE } from "./providers";
import { FORM_SEND_RULE } from "./receiver";
import {
  FORM_RECEIVER_PATH,
  formSendLimits,
  MOST_FORM_SENDS_PER_MINUTE,
} from "./route";

describe("the plugin's form receiver", () => {
  const contributes = pageBuilder().contributes;

  it("is one public POST route, never cached", () => {
    const routes = (contributes?.routes ?? []).filter(
      route => route.path === FORM_RECEIVER_PATH
    );
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({
      method: "POST",
      public: true,
      noStore: true,
    });
    // Public waives sign-in only: no permission and no other gate is mixed in.
    expect(routes[0]).not.toHaveProperty("requiredPermission");
  });

  it("is the plugin's only public route but the site's fonts stylesheet", () => {
    // The fonts stylesheet is read by every visitor's published page, so it
    // takes no sign-in either. Any other route the plugin makes public fails
    // here until it is named.
    const fonts = siteFontsStylesheetRoute();
    expect(
      (contributes?.routes ?? [])
        .filter(route => route.public === true)
        .map(route => `${route.method} ${route.path}`)
        .sort()
    ).toEqual(
      [`${fonts.method} ${fonts.path}`, `POST ${FORM_RECEIVER_PATH}`].sort()
    );
  });

  it("declares its send limit, so the plugin's limiter exists", () => {
    expect(contributes?.limits).toEqual(formSendLimits());
    expect(Object.keys(contributes?.limits ?? {})).toEqual([FORM_SEND_RULE]);
  });

  it("allows ten sends a minute per visitor address unless the site sets another", () => {
    expect(contributes?.limits).toEqual({
      [FORM_SEND_RULE]: {
        type: "window",
        windows: [{ max: 10, perMs: 60_000 }],
      },
    });
  });

  it("counts the sends a minute the site sets", () => {
    expect(
      pageBuilder({ formSendsPerMinute: 100 }).contributes?.limits
    ).toEqual({
      [FORM_SEND_RULE]: {
        type: "window",
        windows: [{ max: 100, perMs: 60_000 }],
      },
    });
    expect(
      pageBuilder({ formSendsPerMinute: MOST_FORM_SENDS_PER_MINUTE })
        .contributes?.limits?.[FORM_SEND_RULE]
    ).toEqual({
      type: "window",
      windows: [{ max: MOST_FORM_SENDS_PER_MINUTE, perMs: 60_000 }],
    });
  });

  it.each([0, -1, 2.5, Infinity, Number.NaN, MOST_FORM_SENDS_PER_MINUTE + 1])(
    "refuses %s sends a minute while the config is read",
    perMinute => {
      expect(() => pageBuilder({ formSendsPerMinute: perMinute })).toThrow(
        /`formSendsPerMinute` is how many forms one visitor address may send a minute/
      );
    }
  );

  it("offers the forms service beside the plugin's others", () => {
    expect(Object.keys(contributes?.services ?? {})).toContain(FORM_SERVICE);
    // The blocks service is still there: the spread kept every other.
    expect(Object.keys(contributes?.services ?? {})).toContain("blocks");
  });
});

describe("the editor's form routes", () => {
  const routes = pageBuilder().contributes?.routes ?? [];

  it.each([EDITOR_FORMS_ROUTE_PATH, EDITOR_FORM_ROUTE_PATH])(
    "%s is one signed-in GET, judged as its caller",
    path => {
      const declared = routes.filter(route => route.path === path);
      expect(declared).toHaveLength(1);
      expect(declared[0]).toMatchObject({ method: "GET", checksAccess: true });
      expect(declared[0]).not.toHaveProperty("public");
    }
  );
});
