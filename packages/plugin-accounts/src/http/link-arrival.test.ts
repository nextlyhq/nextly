/**
 * The Proxy's answer to a visitor arriving from an email link: the token
 * moves out of the address into a short-lived cookie of that page's own,
 * the visitor is sent on to the address without it, and the page carries
 * the referrer rule. Nothing is spent or looked up on arrival.
 *
 * @module http/link-arrival.test
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { resolveAccountsSettings } from "../settings";

import { accounts } from "../plugin";

import { linkArrival, linkArrivalHandler } from "./link-arrival";

// The site asked for the cookie: the arrival moves the token out of the
// address. Without the option nothing here happens (the last cases).
const https = resolveAccountsSettings({
  origin: "https://shop.example.com",
  linkTokens: "cookie",
});
const http = resolveAccountsSettings({
  origin: "http://localhost:3000",
  linkTokens: "cookie",
});

/** A GET to `address` as the site's Proxy hands it on. */
function arriving(address: string, init: RequestInit = {}): Request {
  return new Request(address, init);
}

/** The answer's cookies, each as its `Set-Cookie` line. */
function cookiesOf(response: Response | undefined): string[] {
  return response?.headers.getSetCookie() ?? [];
}

describe("a visitor arriving from an email link", () => {
  it("is sent on to the same page without the token, which a cookie of that page's own keeps for 10 minutes", () => {
    const answer = linkArrival(
      https,
      arriving(
        "https://shop.example.com/account/reset?token=abc-123_XYZ&next=%2Forders"
      )
    );

    expect(answer?.response?.status).toBe(303);
    // A whole address on the site's origin, where the link took the
    // visitor: Next.js's Proxy reads a redirect's Location as a URL and
    // fails the request on a bare path.
    expect(answer?.response?.headers.get("location")).toBe(
      "https://shop.example.com/account/reset?next=%2Forders"
    );
    expect(cookiesOf(answer?.response)).toEqual([
      "__Host-nx-account-link-reset=abc-123_XYZ; Path=/; HttpOnly; SameSite=Lax; Max-Age=600; Secure",
    ]);
    // Nothing on the way may keep the answer, which sets a cookie bound to
    // this visitor: no shared cache, nor one that ignores the host.
    expect(answer?.response?.headers.get("cache-control")).toBe(
      "private, no-store"
    );
    expect(answer?.headers).toEqual({ "Referrer-Policy": "strict-origin" });
  });

  it("gives each kind of link its own cookie, so one never replaces or clears another's", () => {
    const names = (
      [
        "/account/verify",
        "/account/not-me",
        "/account/reset",
        "/account/address",
        "/account/address/cancel",
        "/account/invitation",
      ] as const
    ).map(path => {
      const [line] = cookiesOf(
        linkArrival(http, arriving(`http://localhost:3000${path}?token=t`))
          ?.response
      );
      return line?.split("=")[0];
    });

    expect(names).toEqual([
      "nx-account-link-verify",
      "nx-account-link-not-me",
      "nx-account-link-reset",
      "nx-account-link-address",
      "nx-account-link-address-cancel",
      "nx-account-link-invitation",
    ]);
  });

  it("marks the cookie Secure whenever the request came over HTTPS, and only then on a site set up without it", () => {
    const [plain] = cookiesOf(
      linkArrival(
        http,
        arriving("http://localhost:3000/account/verify?token=t")
      )?.response
    );
    const [overHttps] = cookiesOf(
      linkArrival(
        http,
        arriving("https://localhost:3000/account/verify?token=t")
      )?.response
    );

    expect(plain).toBe(
      "nx-account-link-verify=t; Path=/; HttpOnly; SameSite=Lax; Max-Age=600"
    );
    expect(overHttps).toBe(
      "nx-account-link-verify=t; Path=/; HttpOnly; SameSite=Lax; Max-Age=600; Secure"
    );
  });

  it("finds the page at the path the links are built on, a base path included", () => {
    const settings = resolveAccountsSettings({
      origin: "https://shop.example.com",
      linkTokens: "cookie",
      pages: { acceptInvitation: "/shop/members/invitation" },
    });

    const answer = linkArrival(
      settings,
      arriving("https://shop.example.com/shop/members/invitation?token=t")
    );

    expect(answer?.response?.headers.get("location")).toBe(
      "https://shop.example.com/shop/members/invitation"
    );
    expect(cookiesOf(answer?.response)).toEqual([
      "__Host-nx-account-link-invitation=t; Path=/; HttpOnly; SameSite=Lax; Max-Age=600; Secure",
    ]);
    // The default path is no longer the invitation's page.
    expect(
      linkArrival(
        settings,
        arriving("https://shop.example.com/account/invitation?token=t")
      )
    ).toBeUndefined();
  });

  it("sends a visitor behind the site's proxy on to the site's origin, never to the server's own address or a forwarded host", () => {
    // What Next.js's Proxy hands on behind a load balancer: the server's own
    // address, over http, with the protocol the balancer forwarded. The
    // forwarded host is the visitor's to send, so it is never trusted.
    const answer = linkArrival(
      https,
      arriving("http://localhost:3000/account/reset?token=t", {
        headers: {
          host: "localhost:3000",
          "x-forwarded-host": "evil.example",
          "x-forwarded-proto": "https",
        },
      })
    );

    expect(answer?.response?.headers.get("location")).toBe(
      "https://shop.example.com/account/reset"
    );
    expect(cookiesOf(answer?.response)).toEqual([
      "__Host-nx-account-link-reset=t; Path=/; HttpOnly; SameSite=Lax; Max-Age=600; Secure",
    ]);
  });

  it("only sets the referrer rule on the page once the token is out of its address", () => {
    expect(
      linkArrival(https, arriving("https://shop.example.com/account/reset"))
    ).toEqual({ headers: { "Referrer-Policy": "strict-origin" } });
    expect(
      linkArrival(
        https,
        arriving("https://shop.example.com/account/reset?token=")
      )
    ).toEqual({ headers: { "Referrer-Policy": "strict-origin" } });
  });

  it("leaves alone every other address and the form's own post", () => {
    expect(
      linkArrival(https, arriving("https://shop.example.com/orders?token=t"))
    ).toBeUndefined();
    expect(
      linkArrival(
        https,
        arriving("https://shop.example.com/account/reset/extra?token=t")
      )
    ).toBeUndefined();
    expect(
      linkArrival(
        https,
        arriving("https://shop.example.com/account/reset?token=t", {
          method: "POST",
        })
      )
    ).toBeUndefined();
  });

  it("answers before Nextly has started as after, from the request alone", async () => {
    const handler = linkArrivalHandler(https);
    const request = () =>
      arriving("https://shop.example.com/account/reset?token=t");

    const before = handler.answerBeforeStart?.(request());
    // The context is never read: the answer comes from the settings and
    // the request, so an empty one stands in.
    const after = await handler.handle(request(), {} as PluginContext);

    expect(before?.response?.headers.get("location")).toBe(
      "https://shop.example.com/account/reset"
    );
    expect(after?.response?.headers.get("location")).toBe(
      "https://shop.example.com/account/reset"
    );
  });
});

/**
 * Off by default: a site's own link pages were told to read the token from
 * the address, so the plugin leaves it there until the site asks otherwise.
 */
describe("a site that keeps link tokens in the address, as by default", () => {
  const kept = resolveAccountsSettings({ origin: "https://shop.example.com" });

  it("answers nothing on arrival: no redirect, no cookie, no header", () => {
    expect(
      linkArrival(
        kept,
        arriving("https://shop.example.com/account/reset?token=t")
      )
    ).toBeUndefined();
    expect(
      linkArrival(kept, arriving("https://shop.example.com/account/reset"))
    ).toBeUndefined();
  });

  it("contributes no Proxy handler unless the site asks for the cookie", () => {
    expect(
      accounts({ origin: "https://shop.example.com" }).contributes?.proxy
    ).toBeUndefined();
    expect(
      accounts({
        origin: "https://shop.example.com",
        linkTokens: "cookie",
      }).contributes?.proxy?.map(handler => handler.name)
    ).toEqual(["link-arrival"]);
  });
});
