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
  withoutHeaderValues,
  withoutWebhookUrl,
} from "../address";
import { REDACTED_HEADER_VALUE } from "../types";

const KEY = "address-test-main-secret";
/** A chat service's address: the key is the path's tail and the query. */
const ADDRESS =
  "https://hooks.example.com/services/T0001/B0001/k3yInThePath?token=s3cret#frag";

describe("webhookUrlPrefix", () => {
  it("keeps the scheme, the host and the path's first word when more path follows", () => {
    expect(webhookUrlPrefix(ADDRESS)).toBe(
      "https://hooks.example.com/services/"
    );
    expect(webhookUrlPrefix("https://discord.com/api/webhooks/1/t0k")).toBe(
      "https://discord.com/api/"
    );
  });

  it("shows none of a path that is one segment, however short: it can be the key", () => {
    expect(webhookUrlPrefix("https://example.com/secret")).toBe(
      "https://example.com/"
    );
    expect(webhookUrlPrefix("https://example.com/s/")).toBe(
      "https://example.com/"
    );
  });

  it("shows no first segment that holds anything but letters", () => {
    expect(webhookUrlPrefix("https://example.com/k3y/in")).toBe(
      "https://example.com/"
    );
    expect(webhookUrlPrefix("https://example.com/a.b/in")).toBe(
      "https://example.com/"
    );
  });

  it("keeps a port with its host", () => {
    expect(webhookUrlPrefix("https://example.com:8443/hooks/in")).toBe(
      "https://example.com:8443/hooks/"
    );
  });

  it("never reaches the query or the fragment", () => {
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
  it("answers a sealed address with the stored prefix", () => {
    expect(
      storedUrlPrefix({
        url: sealWebhookUrl(ADDRESS, KEY),
        urlPrefix: "https://hooks.example.com/services/",
      })
    ).toBe("https://hooks.example.com/services/");
  });

  it("works it out from an address written before sealing", () => {
    expect(storedUrlPrefix({ url: ADDRESS, urlPrefix: null })).toBe(
      "https://hooks.example.com/services/"
    );
  });

  it("works it out from a readable address even beside a stored prefix, which an older server may have left stale", () => {
    expect(
      storedUrlPrefix({
        url: "https://new.example.com/hooks/in",
        urlPrefix: "https://old.example.com/services/",
      })
    ).toBe("https://new.example.com/hooks/");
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

  it("takes out the path quoted without its query, and the query quoted alone", () => {
    const path = withoutWebhookUrl(
      "GET /services/T0001/B0001/k3yInThePath answered 404",
      ADDRESS
    );
    expect(path).not.toContain("k3yInThePath");
    const query = withoutWebhookUrl("rejected ?token=s3cret", ADDRESS);
    expect(query).not.toContain("s3cret");
  });

  it("takes out the query quoted without its ?", () => {
    const out = withoutWebhookUrl("rejected token=s3cret", ADDRESS);
    expect(out).not.toContain("s3cret");
  });

  it("takes out a long path segment or query value quoted on its own", () => {
    const keyed =
      "https://hooks.example.com/services/T0001/k3yInThePath?sig=Zx9qLm2Rt8";
    const out = withoutWebhookUrl(
      "segment k3yInThePath unknown; signature Zx9qLm2Rt8 expired",
      keyed
    );
    expect(out).not.toContain("k3yInThePath");
    expect(out).not.toContain("Zx9qLm2Rt8");
  });

  it("takes out a hidden segment made only of letters: a key can be one", () => {
    const out = withoutWebhookUrl(
      "Invalid token receiver-secret",
      "https://hooks.example.com/hooks/receiver-secret"
    );
    expect(out).not.toContain("receiver-secret");
  });

  it("takes out a hidden segment quoted decoded, as a receiver reading its route does", () => {
    const out = withoutWebhookUrl(
      "Invalid token receiver-secret",
      "https://hooks.example.com/hooks/receiver%2Dsecret"
    );
    expect(out).not.toContain("receiver-secret");
  });

  it("leaves the path's plain words and short parts, which carry no key", () => {
    // `services` is shown in the prefix anyway, and `T0001` is too short to
    // be taken out on its own without garbling unrelated text.
    const out = withoutWebhookUrl(
      "services: T0001 unreachable",
      "https://hooks.example.com/services/T0001/k3yInThePath"
    );
    expect(out).toBe("services: T0001 unreachable");
  });

  it("leaves text that does not quote the address as it is", () => {
    expect(withoutWebhookUrl("http 500", ADDRESS)).toBe("http 500");
  });
});

describe("withoutHeaderValues", () => {
  /** A receiver's credential, sent as a stored header. */
  const CREDENTIAL = "Bearer receiver-credential-0123456789";

  it("takes out each stored value a reply quotes, and keeps the rest of the reply", () => {
    const out = withoutHeaderValues(
      `got authorization: ${CREDENTIAL}, x-tenant: tenant-4711-blue`,
      { Authorization: CREDENTIAL, "X-Tenant": "tenant-4711-blue" }
    );
    expect(out).toBe(
      `got authorization: ${REDACTED_HEADER_VALUE}, x-tenant: ${REDACTED_HEADER_VALUE}`
    );
  });

  it("takes out a value as a JSON echo of the request spells it", () => {
    // Quotes and a backslash, which a JSON string escapes: the raw value is not in the echo.
    const value = 'token "with" quotes\\and-a-backslash';
    const echo = JSON.stringify({ headers: { "x-signature": value } });
    expect(echo).not.toContain(value);

    const out = withoutHeaderValues(echo, { "X-Signature": value });
    expect(out).not.toContain(JSON.stringify(value).slice(1, -1));
    expect(out).toBe(
      JSON.stringify({ headers: { "x-signature": "" } }).replace(
        '""',
        `"${REDACTED_HEADER_VALUE}"`
      )
    );
  });

  it("leaves a value shorter than eight characters, which is no key, where it is", () => {
    const text = "region eu-west, answered from eu-west-1";
    expect(withoutHeaderValues(text, { "X-Region": "eu-west" })).toBe(text);
  });

  it("takes a longer value out before a shorter one it begins with", () => {
    const out = withoutHeaderValues("echo: abcdefgh-ijklmnop", {
      "X-Short": "abcdefgh",
      "X-Long": "abcdefgh-ijklmnop",
    });
    expect(out).toBe(`echo: ${REDACTED_HEADER_VALUE}`);
  });

  it("changes nothing for an endpoint with no stored headers", () => {
    expect(withoutHeaderValues(`got ${CREDENTIAL}`, null)).toBe(
      `got ${CREDENTIAL}`
    );
  });
});
