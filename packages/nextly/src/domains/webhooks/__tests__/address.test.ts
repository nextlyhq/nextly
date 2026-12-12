/**
 * A webhook's address at rest: sealed, opened only to send, and named
 * everywhere else by a prefix that keeps the parts that carry keys out.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors";
import {
  isSealedWebhookUrl,
  openWebhookUrl,
  sealWebhookUrl,
  storedUrlPrefix,
  webhookUrlPrefix,
  withoutWebhookUrl,
} from "../address";

const KEY = "address-test-main-secret";
/** A chat service's address: the key is the path's tail and the query. */
const ADDRESS =
  "https://hooks.example.com/services/T0001/B0001/k3yInThePath?token=s3cret#frag";

describe("webhookUrlPrefix", () => {
  it("keeps the scheme, the host and the path's first eight characters", () => {
    expect(webhookUrlPrefix(ADDRESS)).toBe("https://hooks.example.com/service");
  });

  it("keeps a port with its host", () => {
    expect(webhookUrlPrefix("https://example.com:8443/in")).toBe(
      "https://example.com:8443/in"
    );
  });

  it("never reaches the query or the fragment, however short the path", () => {
    const prefix = webhookUrlPrefix("https://example.com/?token=s3cret#k");
    expect(prefix).toBe("https://example.com/");
  });

  it("is empty for an address too malformed to read", () => {
    expect(webhookUrlPrefix("not an address")).toBe("");
  });
});

describe("sealing", () => {
  it("seals an address so no part of it is readable, and opens it back", () => {
    const sealed = sealWebhookUrl(ADDRESS, KEY);
    expect(isSealedWebhookUrl(sealed)).toBe(true);
    expect(sealed).not.toContain("hooks.example.com");
    expect(sealed).not.toContain("s3cret");
    expect(openWebhookUrl(sealed, KEY)).toBe(ADDRESS);
  });

  it("never reads an address as sealed", () => {
    expect(isSealedWebhookUrl(ADDRESS)).toBe(false);
    expect(isSealedWebhookUrl("https://example.com/")).toBe(false);
  });

  it("opens an address written before sealing as it is, needing no key", () => {
    const before = process.env.NEXTLY_SECRET;
    delete process.env.NEXTLY_SECRET;
    try {
      expect(openWebhookUrl(ADDRESS)).toBe(ADDRESS);
    } finally {
      if (before !== undefined) process.env.NEXTLY_SECRET = before;
    }
  });

  it("refuses to open an address sealed with another main secret", () => {
    const sealed = sealWebhookUrl(ADDRESS, KEY);
    expect(() => openWebhookUrl(sealed, "another-main-secret")).toThrow(
      NextlyError
    );
  });
});

describe("storedUrlPrefix", () => {
  it("answers with the stored prefix", () => {
    expect(
      storedUrlPrefix({
        url: sealWebhookUrl(ADDRESS, KEY),
        urlPrefix: "https://hooks.example.com/service",
      })
    ).toBe("https://hooks.example.com/service");
  });

  it("works it out from an address written before sealing", () => {
    expect(storedUrlPrefix({ url: ADDRESS, urlPrefix: null })).toBe(
      "https://hooks.example.com/service"
    );
  });

  it("is empty for a sealed address with no prefix, never the sealed text", () => {
    expect(
      storedUrlPrefix({ url: sealWebhookUrl(ADDRESS, KEY), urlPrefix: null })
    ).toBe("");
  });
});

describe("withoutWebhookUrl", () => {
  it("puts the host where error text quotes the address", () => {
    const text = `request to ${ADDRESS} failed, reason: connect ECONNREFUSED`;
    const out = withoutWebhookUrl(text, ADDRESS);
    expect(out).toBe(
      "request to hooks.example.com failed, reason: connect ECONNREFUSED"
    );
  });

  it("takes out the path and query quoted on their own", () => {
    const out = withoutWebhookUrl(
      "GET /services/T0001/B0001/k3yInThePath?token=s3cret answered 404",
      ADDRESS
    );
    expect(out).not.toContain("k3yInThePath");
    expect(out).not.toContain("s3cret");
  });

  it("leaves text that does not quote the address as it is", () => {
    expect(withoutWebhookUrl("http 500", ADDRESS)).toBe("http 500");
  });
});
