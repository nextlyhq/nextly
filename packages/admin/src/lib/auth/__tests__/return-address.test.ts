/**
 * The sign-in page's return address: where a browser goes once it has a
 * session, when the server sent it to sign in from a page it opened (an OAuth
 * callback reached with an expired session, say) and asked to come back.
 *
 * The address arrives in the query string, which anyone can write into a
 * link, so it is held to core's own rules before it is followed: an admin
 * page, or a page of the site outside the admin (a staff-only page that sent
 * a signed-out browser to sign in), and never another origin.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ROUTES } from "@admin/constants/routes";

import {
  afterSignInAddress,
  landingAfterSignIn,
  returnAddress,
  returnWithSession,
  signInAddress,
} from "../return-address";

const CALLBACK =
  "/admin/api/plugins/@nextlyhq/plugin-seo/connections/search-console/callback?code=4%2F0Ab&state=s-1";

/** Addresses whose normalized form is no path on this site. */
const NO_PATH_ONCE_NORMALIZED = [
  "/.//evil.example",
  "/..//evil.example",
  "/a/..//evil.example",
  "/%2e%2e//evil.example",
  "/admin/..//evil.example",
  "/./\\evil.example",
  "/.\\/evil.example",
  "/.%2e//evil.example",
  "/a/b/../..//evil.example",
  "/./..//evil.example?tab=1#top",
  "/.//",
];

function at(address: string): void {
  window.history.replaceState(null, "", address);
}

function signInReturningTo(next: string): void {
  at(`${ROUTES.LOGIN}?${new URLSearchParams({ next })}`);
}

beforeEach(() => {
  window.sessionStorage.clear();
});

afterEach(() => {
  at("/");
  vi.useRealTimers();
});

describe("returnAddress", () => {
  it("is the address the sign-in page was asked to return to", () => {
    signInReturningTo(CALLBACK);
    expect(returnAddress()).toBe(CALLBACK);
  });

  it.each([
    ["another site", "https://elsewhere.example/admin"],
    ["an address without a scheme", "//elsewhere.example/admin"],
    ["a backslash that reads as another site", "/\\elsewhere.example"],
    ["the sign-in page itself", `${ROUTES.LOGIN}?next=/admin/x`],
    ["the admin root, where sign-in goes anyway", "/admin"],
  ])("is none for %s", (_, next) => {
    signInReturningTo(next);
    expect(returnAddress()).toBeNull();
  });

  it.each([
    ["a page of the site outside the admin", "/account", "/account"],
    [
      "one with its query and fragment",
      "/members/area?tab=1#top",
      "/members/area?tab=1#top",
    ],
    [
      "one normalized as the browser follows it",
      "/members/a/../b",
      "/members/b",
    ],
  ])("is %s, the way back for a staff-only page", (_, next, expected) => {
    // A page of the site may send a signed-out browser here to sign in and
    // come back; it is held to core's rule for a path on this site.
    signInReturningTo(next);
    expect(returnAddress()).toBe(expected);
  });

  it.each(NO_PATH_ONCE_NORMALIZED)(
    "is none for %j, checked again after it is normalized",
    next => {
      signInReturningTo(next);
      expect(returnAddress()).toBeNull();
    }
  );

  it("is none when nothing was asked", () => {
    at(ROUTES.LOGIN);
    expect(returnAddress()).toBeNull();
  });

  it("is none on any page but the sign-in page", () => {
    at(`/admin/collections/posts?${new URLSearchParams({ next: CALLBACK })}`);
    expect(returnAddress()).toBeNull();
  });
});

describe("afterSignInAddress", () => {
  it("is the return address on the sign-in page", () => {
    signInReturningTo(CALLBACK);
    expect(afterSignInAddress()).toBe(CALLBACK);
  });

  it("is the dashboard on the sign-in page with nowhere to return to", () => {
    signInReturningTo("https://elsewhere.example/");
    expect(afterSignInAddress()).toBe(ROUTES.DASHBOARD);
  });

  it("is the screen the sign-in form was drawn in place of", () => {
    at("/admin/collections/posts?page=2");
    expect(afterSignInAddress()).toBe("/admin/collections/posts?page=2");
  });
});

describe("landingAfterSignIn", () => {
  it("is the return address when the server named only the admin root", () => {
    // What the server answers for a login that carried no destination.
    signInReturningTo(CALLBACK);
    expect(landingAfterSignIn("/admin")).toBe(CALLBACK);
    expect(landingAfterSignIn(undefined)).toBe(CALLBACK);
    expect(landingAfterSignIn(null)).toBe(CALLBACK);
  });

  it("is the destination the login carried", () => {
    signInReturningTo(CALLBACK);
    expect(landingAfterSignIn("/admin/collections/posts")).toBe(
      "/admin/collections/posts"
    );
  });

  it.each(NO_PATH_ONCE_NORMALIZED)(
    "is the dashboard for a person signing in with %j asked for",
    next => {
      signInReturningTo(next);
      expect(landingAfterSignIn("/admin")).toBe(ROUTES.DASHBOARD);
    }
  );

  it("is the dashboard with neither", () => {
    at(ROUTES.LOGIN);
    expect(landingAfterSignIn("/admin")).toBe(ROUTES.DASHBOARD);
  });
});

describe("returnWithSession", () => {
  it("opens the return address in place of the sign-in page", () => {
    signInReturningTo(CALLBACK);
    const open = vi.fn();

    expect(returnWithSession(open)).toBe(true);
    expect(open).toHaveBeenCalledWith(CALLBACK);
  });

  it("opens nothing with nowhere to return to", () => {
    at(ROUTES.LOGIN);
    const open = vi.fn();

    expect(returnWithSession(open)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it.each(NO_PATH_ONCE_NORMALIZED)(
    "opens nothing for a person already signed in with %j asked for",
    next => {
      signInReturningTo(next);
      const open = vi.fn();

      expect(returnWithSession(open)).toBe(false);
      expect(open).not.toHaveBeenCalled();
    }
  );

  it("does not open the same address again when it sent the browser straight back", () => {
    // The address refused the session the sign-in page found. Opening it
    // again would send the browser round the same two pages for ever.
    vi.useFakeTimers({ toFake: ["Date"] });
    signInReturningTo(CALLBACK);
    const open = vi.fn();
    expect(returnWithSession(open)).toBe(true);

    vi.setSystemTime(Date.now() + 2_000);
    expect(returnWithSession(open)).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("opens nothing when the return cannot be remembered", () => {
    // Without the record, a return the address refuses would come straight
    // back and be opened again, for ever: the dashboard is the safe answer.
    signInReturningTo(CALLBACK);
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("refused", "SecurityError");
      });
    const open = vi.fn();
    try {
      expect(returnWithSession(open)).toBe(false);
      expect(open).not.toHaveBeenCalled();
    } finally {
      setItem.mockRestore();
    }
  });

  it("opens it again once that return is long past", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    signInReturningTo(CALLBACK);
    const open = vi.fn();
    returnWithSession(open);

    vi.setSystemTime(Date.now() + 10 * 60_000);
    expect(returnWithSession(open)).toBe(true);
    expect(open).toHaveBeenCalledTimes(2);
  });
});

describe("signInAddress", () => {
  const REQUEST =
    "/admin/cli-sign-in?request=ncr_0123456789abcdef0123456789abcdef";

  it("asks the sign-in page to return to this page, its query included", () => {
    at(REQUEST);
    expect(signInAddress()).toBe(
      `${ROUTES.LOGIN}?next=${encodeURIComponent(REQUEST)}`
    );
  });

  it("returns there once signed in", () => {
    at(REQUEST);
    at(signInAddress());
    expect(landingAfterSignIn()).toBe(REQUEST);
  });

  it.each([
    ["the admin root, where sign-in lands anyway", "/admin"],
    ["a signed-out page, which would loop", ROUTES.FORGOT_PASSWORD],
    ["a page outside the admin", "/account"],
  ])("carries nothing from %s", (_, page) => {
    at(page);
    expect(signInAddress()).toBe(ROUTES.LOGIN);
  });

  it("lands a hostile return address on the dashboard, never another site", () => {
    signInReturningTo("//elsewhere.example/admin");
    expect(landingAfterSignIn()).toBe(ROUTES.DASHBOARD);
  });
});
