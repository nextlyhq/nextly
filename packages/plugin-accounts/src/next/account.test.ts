/**
 * The signed-in account for a server component, and the link pages' header
 * and metadata, with Next.js's request APIs stood in for.
 *
 * @module next/account.test
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FlowDeps } from "../flows/deps";
import type { SignedInAccount } from "../flows/sessions";
import type { AccountsServer } from "../server/contract";
import { accountsService } from "../server/service";
import { resolveAccountsSettings } from "../settings";
import { fakeAccountsCore } from "../testing";

import { currentAccount, requireAccount } from "./account";
import { linkPageHeaders, linkPageMetadata, linkPageToken } from "./link-page";

const ORIGIN = "https://shop.example.com";

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirected to ${to}`);
  }
}

const next = vi.hoisted(() => ({
  headers: new Headers(),
  cookies: new Map<string, string>(),
  server: undefined as unknown,
}));

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(next.headers),
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = next.cookies.get(name);
        return value === undefined ? undefined : { name, value };
      },
    }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));
vi.mock("../server/installed", () => ({
  accountsServer: () => Promise.resolve(next.server),
}));

const dana: SignedInAccount = {
  id: "acc_1",
  name: "Dana",
  address: "dana@example.com",
  verified: true,
};

/** The plugin's real functions over settings alone, answering `account` for the session `held`. */
function serve(held: string, account: SignedInAccount): AccountsServer {
  // Only what the helpers over settings read: every flow a test reaches is
  // replaced, so no database is needed.
  const deps = {
    settings: resolveAccountsSettings({
      origin: ORIGIN,
      pages: { signIn: "/members/sign-in" },
    }),
    core: fakeAccountsCore(),
    now: () => new Date(),
  } as unknown as FlowDeps;
  const server: AccountsServer = {
    ...accountsService(() => deps),
    currentAccount: ({ visitor }) =>
      Promise.resolve(visitor.sessionToken === held ? account : null),
  };
  next.server = server;
  return server;
}

beforeEach(() => {
  next.headers = new Headers();
  serve("live", dana);
});

describe("the signed-in account for a server component", () => {
  it("is the account the request's session cookie names", async () => {
    next.headers = new Headers({ cookie: "__Host-nx-account=live" });

    expect(await currentAccount()).toEqual(dana);
    expect(await requireAccount({ returnTo: "/orders" })).toEqual(dana);
  });

  it("is nobody without a session, and the page that requires one sends the visitor to sign in and back", async () => {
    next.headers = new Headers({ cookie: "__Host-nx-account=ended" });

    expect(await currentAccount()).toBeNull();
    await expect(
      requireAccount({ returnTo: "/orders/7?tab=items" })
    ).rejects.toMatchObject({
      to: "/members/sign-in?next=%2Forders%2F7%3Ftab%3Ditems",
    });
  });

  it("drops a return address that is not a path on the site", async () => {
    for (const unsafe of [
      "https://evil.example/x",
      "//evil.example/x",
      "/%2F%2Fevil.example",
    ]) {
      await expect(requireAccount({ returnTo: unsafe })).rejects.toMatchObject({
        to: "/members/sign-in",
      });
    }
    await expect(requireAccount()).rejects.toMatchObject({
      to: "/members/sign-in",
    });
  });
});

/**
 * The value is the point, for all six pages and by either way. `no-referrer`
 * makes a browser post the form with `Origin: null` until the page's
 * JavaScript runs, which Next.js refuses, so the visitor's press fails.
 * `same-origin` sends the page's whole address, the link's token in it, with
 * every request to the site itself, and so into the site's own logs.
 */
describe("a page a link from an email lands on", () => {
  it("sends the site's address only, by its metadata and by its header", () => {
    expect(linkPageMetadata).toEqual({ referrer: "strict-origin" });
    expect(
      linkPageHeaders({
        origin: ORIGIN,
        pages: { reset: "/members/reset" },
      })
    ).toEqual(
      [
        "/account/verify",
        "/account/not-me",
        "/members/reset",
        "/account/address",
        "/account/address/cancel",
        "/account/invitation",
      ].map(source => ({
        source,
        headers: [{ key: "Referrer-Policy", value: "strict-origin" }],
      }))
    );
  });
});

/**
 * The token a link page's form sends: from the cookie the Proxy moved it
 * into, else from the address, on a site without the Proxy. With neither,
 * the browser refused the cookie (or the link was opened bare), and the
 * page says so in words the visitor can act on.
 */
describe("a link page's token", () => {
  beforeEach(() => {
    next.cookies = new Map();
  });

  const options = { origin: ORIGIN, linkTokens: "cookie" as const };

  it("stays in that page's own cookie once the Proxy took it out of the address, never put in the page", async () => {
    next.cookies.set("__Host-nx-account-link-reset", "from-cookie");

    // Empty: the form sends no token, and the action reads the cookie.
    await expect(linkPageToken(options, "reset", {})).resolves.toEqual({
      token: "",
    });
  });

  it("comes from the address on a site without the Proxy", async () => {
    await expect(
      linkPageToken(options, "acceptInvitation", { token: "from-address" })
    ).resolves.toEqual({ token: "from-address" });
  });

  it("is missing when the browser kept no cookie, and the page says what to do", async () => {
    // Another kind of link's cookie is not this page's.
    next.cookies.set("__Host-nx-account-link-verify", "other-kind");

    await expect(linkPageToken(options, "reset", {})).resolves.toEqual({
      token: null,
      message:
        "Your browser didn't keep this link. Allow cookies for this site, or open the link from your email again.",
    });
  });
});

describe("a link page's token on a site that keeps it in the address, as by default", () => {
  beforeEach(() => {
    next.cookies = new Map();
  });

  it("comes from the address alone, whatever cookie the browser holds", async () => {
    next.cookies.set("__Host-nx-account-link-reset", "a-cookie");

    await expect(
      linkPageToken({ origin: ORIGIN }, "reset", { token: "from-address" })
    ).resolves.toEqual({ token: "from-address" });
    await expect(
      linkPageToken({ origin: ORIGIN }, "reset", {})
    ).resolves.toMatchObject({ token: null });
  });
});
