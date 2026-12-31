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
  withoutEndpointValues,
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

/** Text with an address alone taken out: an endpoint with no stored headers. */
const withoutWebhookUrl = (text: string, url: string) =>
  withoutEndpointValues(text, { url });

/** Text with stored header values alone taken out: none quotes this address. */
const withoutHeaderValues = (
  text: string,
  headers: Record<string, string> | null
) => withoutEndpointValues(text, { url: "https://receiver.test/", headers });

describe("withoutEndpointValues, the address", () => {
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

describe("withoutEndpointValues, the stored headers", () => {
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

  // Fetch strips a header value's leading and trailing spaces and tabs before it is sent, so a
  // receiver echoes the value without them, whatever was stored.
  it("rests on fetch sending a value without its leading and trailing spaces and tabs", () => {
    const sent = new Request("http://receiver.test/", {
      headers: { Authorization: ` \t${CREDENTIAL} \t` },
    });
    expect(sent.headers.get("Authorization")).toBe(CREDENTIAL);
  });

  it("takes out a value stored with leading or trailing spaces or tabs, as it was sent: trimmed", () => {
    for (const stored of [
      `${CREDENTIAL} `,
      `\t${CREDENTIAL}`,
      ` ${CREDENTIAL}\t `,
    ]) {
      const out = withoutHeaderValues(`got authorization: ${CREDENTIAL}`, {
        Authorization: stored,
      });
      expect(out, JSON.stringify(stored)).toBe(
        `got authorization: ${REDACTED_HEADER_VALUE}`
      );
    }
  });

  it("takes out the trimmed value as a JSON echo spells it", () => {
    const value = 'tok"en-with-a-quote-0123';
    const echo = JSON.stringify({ headers: { authorization: value } });
    const out = withoutHeaderValues(echo, { Authorization: `  ${value} ` });
    expect(out).not.toContain(JSON.stringify(value).slice(1, -1));
  });

  // A receiver that reads the credential out of the header can echo it without its scheme.
  it("takes out the credentials of a value with an authorization scheme, echoed without it", () => {
    const out = withoutHeaderValues("token: receiver-credential-0123456789", {
      Authorization: CREDENTIAL,
    });
    expect(out).toBe(`token: ${REDACTED_HEADER_VALUE}`);
  });

  it("takes out a Basic value's user and password, and the password alone, as a receiver decodes them", () => {
    const padded = Buffer.from("hook-user:hook-password-0123").toString(
      "base64"
    );
    expect(padded).toMatch(/=$/);
    // Stored with its padding or without: a receiver decodes both alike.
    for (const credentials of [padded, padded.replace(/=+$/, "")]) {
      const out = withoutHeaderValues(
        "pair hook-user:hook-password-0123, password hook-password-0123",
        { Authorization: `Basic ${credentials}` }
      );
      expect(out, credentials).toBe(
        `pair ${REDACTED_HEADER_VALUE}, password ${REDACTED_HEADER_VALUE}`
      );
    }
  });

  it("leaves a scheme's short credentials, and a Basic value that is not base64, where they are", () => {
    const text = "token abc123, scheme Basic not-base64!!";
    expect(
      withoutHeaderValues(text, {
        Authorization: "Bearer abc123",
        "X-Other": "Basic not-base64!!",
      })
    ).toBe(text.replace("Basic not-base64!!", REDACTED_HEADER_VALUE));
  });

  it("splits no value that carries no authorization scheme: a user agent's words stay", () => {
    const text = "agent Nextly Webhooks 1.0, version Webhooks 1.0";
    expect(
      withoutHeaderValues(text, { "User-Agent": "Nextly Webhooks 1.0" })
    ).toBe(`agent ${REDACTED_HEADER_VALUE}, version Webhooks 1.0`);
  });

  it("changes nothing for an endpoint with no stored headers", () => {
    expect(withoutHeaderValues(`got ${CREDENTIAL}`, null)).toBe(
      `got ${CREDENTIAL}`
    );
  });
});

describe("withoutEndpointValues, any reply", () => {
  const URL_WITH_KEY = "https://hooks.example.com/hooks/receiver-route-key";
  const VALUE = 'Kd8/qT+w4&\u00e9"x<z=';
  const R = REDACTED_HEADER_VALUE;
  const at = (unit: string) => unit.charCodeAt(0).toString(16).padStart(4, "0");
  const escaped = (value: string) =>
    [...value].map(unit => `\\u${at(unit)}`).join("");
  const base64 = (value: string) =>
    Buffer.from(value, "utf8").toString("base64");
  /** What an endpoint sending `headers` keeps of `text`. */
  const kept = (text: string, headers: Record<string, string>) =>
    withoutEndpointValues(text, { url: URL_WITH_KEY, headers });

  // The value a reply holds, as each writer of one may write it.
  it.each<[string, (value: string) => string]>([
    ["text", value => value],
    ["JSON 1", value => JSON.stringify(value).slice(1, -1)],
    [
      "JSON 2",
      value => JSON.stringify(value).slice(1, -1).replaceAll("/", "\\/"),
    ],
    [
      "JSON 3",
      value =>
        value.replace(/["&+<=\u00e9]/g, unit => `\\u${at(unit).toUpperCase()}`),
    ],
    ["JSON 4", escaped],
    ["JSON 5", value => JSON.stringify(JSON.stringify(value)).slice(3, -3)],
    ["address 1", value => encodeURIComponent(value)],
    [
      "address 2",
      value =>
        encodeURIComponent(value).replace(/%[0-9A-F]{2}/g, unit =>
          unit.toLowerCase()
        ),
    ],
    [
      "page",
      value =>
        value
          .replaceAll("&", "&amp;")
          .replaceAll('"', "&quot;")
          .replaceAll("<", "&lt;")
          .replaceAll("/", "&#x2F;")
          .replaceAll("+", "&#43;"),
    ],
  ])("keeps no stored value of a reply: %s", (_, written) => {
    const text = `before ${written(VALUE)} after`;
    expect(kept(text, { "X-Value": VALUE })).toBe(`before ${R} after`);
  });

  it("keeps the rest of a reply as it was written", () => {
    const text = '{"a":"one\\/two \\u00e9 %41 &amp;","b":"\\n"}';
    expect(kept(text, { "X-Value": VALUE })).toBe(text);
  });

  it("keeps no stored value of a reply: values 1", () => {
    for (const value of [
      "C:\\new\\table-4711",
      "a%2Fb%2Fc-4711",
      "x&amp;y-4711",
    ]) {
      const text = `${value} ${JSON.stringify(value)}`;
      expect(kept(text, { "X-Value": value })).toBe(`${R} "${R}"`);
    }
  });

  // The two kinds of value may hold parts of each other, in either direction.
  it.each([
    ["values 2", "tenant/receiver-route-key/4711-blue"],
    ["values 3", "receiver-route-key-4711-blue"],
    ["values 4", "4711-blue-receiver-route-key"],
  ])("keeps no stored value of a reply: %s", (_, value) => {
    expect(kept(`got ${value}.`, { "X-Value": value })).toBe(`got ${R}.`);
  });

  it("keeps no stored value of a reply: values 5", () => {
    expect(
      kept("got one-two-three-four-five.", {
        "X-A": "one-two-three",
        "X-B": "three-four-five",
      })
    ).toBe(`got ${R}.`);
  });

  it("names the host where only the address is quoted beside a header value", () => {
    expect(
      kept(`receiver-route-key ${VALUE} hooks`, { "X-Value": VALUE })
    ).toBe(`hooks.example.com ${R} hooks`);
  });

  it("keeps no stored value of a reply: parts 1", () => {
    const pair = "account-4711-blue:";
    for (const header of [
      { Authorization: `Basic ${base64(pair)}` },
      { Authorization: `Basic ${base64(`${pair}pass-0123-word`)}` },
      { Authorization: `ApiKey ${base64(`${pair}pass-0123-word`)}` },
      { Authorization: `Custom ${pair}pass-0123-word` },
    ]) {
      expect(kept("user account-4711-blue.", header)).toBe(`user ${R}.`);
    }
    expect(
      kept("pass pass-0123-word.", {
        Authorization: `Basic ${base64("me:pass-0123-word")}`,
      })
    ).toBe(`pass ${R}.`);
  });

  it("keeps no stored value of a reply: parts 2", () => {
    // Bytes whose base64 holds both characters the two alphabets differ in, and padding.
    const pair = "user-\u00fb\u00ff\u00be:>>>???~~~1";
    const sent = base64(pair);
    expect(sent).toMatch(/=$/);
    const bare = sent.replace(/=+$/, "");
    const other = bare.replaceAll("+", "-").replaceAll("/", "_");
    expect(other).not.toBe(bare);
    for (const [stored, quoted] of [
      [sent, bare],
      [sent, other],
      [other, bare],
    ]) {
      expect(kept(`got ${quoted}.`, { Authorization: `Basic ${stored}` })).toBe(
        `got ${R}.`
      );
    }
  });

  it("keeps no stored value of a reply: parts 3", () => {
    expect(
      kept("token tok-0123-abcd, id client-4711.", {
        Authorization: 'Token token="tok-0123-abcd", id=client-4711',
      })
    ).toBe(`token ${R}, id ${R}.`);
    expect(
      kept('{"session":"ses-0123-abcd","tenant":"tenant-4711"}', {
        Cookie: 'session=ses-0123-abcd; tenant="tenant-4711"',
      })
    ).toBe(`{"session":"${R}","tenant":"${R}"}`);
  });

  it("keeps no stored value of a reply: parts 4", () => {
    for (const name of [
      "Authorization",
      "authorization",
      "Proxy-Authorization",
    ]) {
      expect(kept("got key-0123-abcd.", { [name]: "SSWS key-0123-abcd" })).toBe(
        `got ${R}.`
      );
    }
  });

  it("answers for the largest reply it is given in bounded time", () => {
    const size = 64 * 1024;
    const headers = {
      Authorization: `Basic ${base64("account-4711:pass-0123-word")}`,
      "X-Value": VALUE,
      "X-Run": "aaaaaaaaaaaa",
    };
    for (const unit of [
      "\\u0041",
      "\\\\",
      "%41",
      "%C3%A9",
      "%25",
      "&amp;",
      "&",
      "%",
      "\\",
      "a",
    ]) {
      const text = unit.repeat(Math.ceil(size / unit.length));
      const from = performance.now();
      kept(text, headers);
      expect(performance.now() - from, unit).toBeLessThan(2_000);
    }
  });

  it("answers for many stored values, all along the largest reply, in bounded time and space", () => {
    const text = "a".repeat(64 * 1024);
    const headers = Object.fromEntries(
      Array.from({ length: 400 }, (_, n) => [`X-Value-${n}`, "a".repeat(8 + n)])
    );
    const from = performance.now();
    const before = process.memoryUsage().heapTotal;
    expect(kept(text, headers)).toBe(R);
    expect(performance.now() - from).toBeLessThan(2_000);
    expect(process.memoryUsage().heapTotal - before).toBeLessThan(200_000_000);
  });

  it("answers for many long stored values the largest reply nearly holds in bounded time", () => {
    const half = "a".repeat(4_000);
    const headers = Object.fromEntries(
      Array.from({ length: 50 }, (_, n) => [
        `X-Value-${n}`,
        `${half}b${n}${half}`,
      ])
    );
    const from = performance.now();
    expect(kept("a".repeat(64 * 1024), headers)).toBe(R);
    expect(performance.now() - from).toBeLessThan(2_000);
  });

  it("answers for a long stored value in bounded time", () => {
    for (const unit of [" ", "a", "=", '="', "a=", "%41", "\\\\"]) {
      const value = `Token x${unit.repeat(32 * 1024)}x`;
      const from = performance.now();
      const out = kept(`got ${value}.`, { Authorization: value });
      expect(performance.now() - from, unit).toBeLessThan(2_000);
      expect(out, unit).not.toContain("Token x");
    }
  });

  it("keeps nothing of a reply it cannot read", () => {
    let text = VALUE;
    for (let times = 0; times < 12; times += 1) text = encodeURIComponent(text);
    expect(kept(`got ${text}.`, { "X-Value": VALUE })).toBe(R);
  });

  it("keeps nothing of a reply, and does not throw, where a stored value cannot be read", () => {
    const headers = { "X-Value": 4711 } as unknown as Record<string, string>;
    expect(kept("got anything", headers)).toBe(R);
  });

  it("leaves short parts, and a reply's ordinary words, where they are", () => {
    const text = "user hook, session on, region eu-west: webhooks accepted";
    expect(
      kept(text, {
        Authorization: `Basic ${base64("hook:abc")}`,
        Cookie: "session=on",
        "X-Region": "eu-west",
        // Long as stored, short once read.
        "X-Word": "%68%6F%6F%6B",
      })
    ).toBe(text);
  });
});
