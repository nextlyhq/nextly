/**
 * The first administrator's sign-in link, apart from the database: the token is minted for the
 * link's own purpose, for the account, for an hour, voiding the one before; spending answers the
 * account or nothing; and the printed link lands on the set-password screen in its
 * first-administrator mode. The store itself, spent once and refused after it expires, is
 * covered on every dialect in `first-admin-link.integration.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";

import {
  FIRST_ADMIN_LINK_LIFETIME_MS,
  FIRST_ADMIN_LINK_PURPOSE,
  firstAdminLinkUrl,
  issueFirstAdminLink,
  spendFirstAdminLink,
} from "../first-admin-link";

describe("issueFirstAdminLink", () => {
  it("mints the link's own purpose for the account, for an hour, voiding the earlier link", async () => {
    const expiresAt = new Date("2026-12-08T13:00:00Z");
    const mintToken = vi.fn(async () => ({
      token: "tok",
      expiresAt,
      ref: "ref",
    }));
    expect(await issueFirstAdminLink({ mintToken }, "user-1")).toEqual({
      token: "tok",
      expiresAt,
    });
    expect(mintToken).toHaveBeenCalledWith({
      purpose: "first-admin.set-password",
      subject: "user-1",
      expiresInMs: 3_600_000,
      voidEarlier: true,
    });
    expect(FIRST_ADMIN_LINK_LIFETIME_MS).toBe(3_600_000);
  });
});

describe("spendFirstAdminLink", () => {
  it("spends the token under the link's purpose and answers the account", async () => {
    const consumeToken = vi.fn(async () => ({
      ok: true as const,
      subject: "user-1",
      data: null,
    }));
    expect(await spendFirstAdminLink({ consumeToken }, "tok")).toBe("user-1");
    expect(consumeToken).toHaveBeenCalledWith({
      purpose: FIRST_ADMIN_LINK_PURPOSE,
      token: "tok",
    });
  });

  it.each(["invalid", "expired", "spent"] as const)(
    "answers no account for a token the store refuses as %s",
    async reason => {
      const consumeToken = vi.fn(async () => ({ ok: false as const, reason }));
      expect(await spendFirstAdminLink({ consumeToken }, "tok")).toBeNull();
    }
  );
});

describe("firstAdminLinkUrl", () => {
  it("lands on the set-password screen in its first-administrator mode, on the site's address", () => {
    const url = new URL(
      firstAdminLinkUrl("a+b/c=", {
        NEXT_PUBLIC_APP_URL: "https://cms.example.test/",
      })
    );
    expect(url.origin).toBe("https://cms.example.test");
    expect(url.pathname).toBe("/admin/reset-password");
    expect(url.searchParams.get("for")).toBe("first-admin");
    // Carried exactly, whatever characters the token holds.
    expect(url.searchParams.get("token")).toBe("a+b/c=");
  });

  it("guesses no address when the project names none, giving the path to open on the site", () => {
    // No address is guessed: with none configured, the link is the path to
    // open on the site's address, never one on a port it may not serve.
    expect(firstAdminLinkUrl("tok", {})).toBe(
      "/admin/reset-password?for=first-admin&token=tok"
    );
    expect(
      firstAdminLinkUrl("tok", { NEXT_PUBLIC_APP_URL: "  " })
    ).not.toContain("localhost");
    // Vercel's production address, as every other link without a request uses.
    expect(
      firstAdminLinkUrl("tok", {
        VERCEL_PROJECT_PRODUCTION_URL: "cms.example.app",
      })
    ).toBe(
      "https://cms.example.app/admin/reset-password?for=first-admin&token=tok"
    );
  });
});
