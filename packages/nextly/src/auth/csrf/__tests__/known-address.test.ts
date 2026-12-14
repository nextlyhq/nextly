import { describe, expect, it } from "vitest";

import { requestAddress, type AddressSources } from "../known-address";

/**
 * Which addresses a request may lend to a link that leaves the browser. A
 * password-reset or invite link built from a forged `Host` sends the
 * recipient's token to whoever forged it, so only an address the site has
 * said is its own counts: one listed in `NEXTLY_ALLOWED_ORIGINS`, one of
 * Vercel's own addresses, or, under `next dev` only, this machine's.
 */

/** The address the server reads as its own, never the one the browser used. */
const SERVER_URL = "http://internal:3000/admin/api/auth/forgot-password";

function sentWith(headers: Record<string, string>, url = SERVER_URL): Request {
  return new Request(url, { method: "POST", headers });
}

function sources(overrides: Partial<AddressSources> = {}): AddressSources {
  return {
    trustProxy: false,
    allowedOrigins: [],
    vercelHosts: [],
    development: false,
    ...overrides,
  };
}

const dev = (o: Partial<AddressSources> = {}) =>
  sources({ development: true, ...o });
const prod = (o: Partial<AddressSources> = {}) =>
  sources({ development: false, ...o });

describe("this machine's addresses", () => {
  const loopback = [
    ["localhost:3005", "http://localhost:3005"],
    ["127.0.0.1:3000", "http://127.0.0.1:3000"],
    ["[::1]:4000", "http://[::1]:4000"],
    ["localhost", "http://localhost"],
  ] as const;

  for (const [host, origin] of loopback) {
    it(`are known in development: ${host}`, () => {
      expect(requestAddress(sentWith({ host }), dev())).toEqual({
        known: true,
        origin,
      });
    });

    it(`are not known in production, and still named for the message: ${host}`, () => {
      expect(requestAddress(sentWith({ host }), prod())).toEqual({
        known: false,
        origin,
      });
    });
  }

  it("ignore case in the host and answer it lowercased", () => {
    expect(requestAddress(sentWith({ host: "LocalHost:3005" }), dev())).toEqual(
      { known: true, origin: "http://localhost:3005" }
    );
  });

  it("do not stretch to a name below localhost, which a page can rebind", () => {
    expect(
      requestAddress(sentWith({ host: "evil.localhost:3000" }), dev())
    ).toEqual({ known: false, origin: "http://evil.localhost:3000" });
  });

  it("do not stretch to a name that only starts like one", () => {
    expect(
      requestAddress(sentWith({ host: "127.0.0.1.evil.com" }), dev())
    ).toEqual({ known: false, origin: "http://127.0.0.1.evil.com" });
  });
});

describe("an address listed in NEXTLY_ALLOWED_ORIGINS", () => {
  const listed = { allowedOrigins: ["https://cms.example.com"] };
  const https = "https://internal:3000/admin/api/x";

  it("is known in both modes", () => {
    const request = sentWith({ host: "cms.example.com" }, https);
    for (const mode of [dev(listed), prod(listed)]) {
      expect(requestAddress(request, mode)).toEqual({
        known: true,
        origin: "https://cms.example.com",
      });
    }
  });

  it("is matched whole: another scheme is another address", () => {
    expect(
      requestAddress(sentWith({ host: "cms.example.com" }), prod(listed))
    ).toEqual({ known: false, origin: "http://cms.example.com" });
  });

  it("is matched whole: another port is another address", () => {
    expect(
      requestAddress(
        sentWith({ host: "cms.example.com:8443" }, https),
        prod(listed)
      )
    ).toEqual({ known: false, origin: "https://cms.example.com:8443" });
  });

  it("matches a scheme's default port written out, and a listed entry's trailing slash", () => {
    expect(
      requestAddress(
        sentWith({ host: "cms.example.com:443" }, https),
        prod({ allowedOrigins: ["https://CMS.example.com/"] })
      )
    ).toEqual({ known: true, origin: "https://cms.example.com" });
  });

  it("ignores a listed entry that is not an address, rather than matching on it", () => {
    expect(
      requestAddress(
        sentWith({ host: "cms.example.com" }, https),
        prod({ allowedOrigins: ["*", "cms.example.com", ""] })
      )
    ).toEqual({ known: false, origin: "https://cms.example.com" });
  });
});

describe("Vercel's own addresses", () => {
  const vercel = { vercelHosts: ["my-site-abc123.vercel.app", "my-site.com"] };
  const https = "https://internal/admin/api/x";

  it("are known over https in both modes", () => {
    for (const host of vercel.vercelHosts) {
      for (const mode of [dev(vercel), prod(vercel)]) {
        expect(requestAddress(sentWith({ host }, https), mode)).toEqual({
          known: true,
          origin: `https://${host}`,
        });
      }
    }
  });

  it("are not known over plain http", () => {
    expect(
      requestAddress(sentWith({ host: "my-site.com" }), prod(vercel))
    ).toEqual({ known: false, origin: "http://my-site.com" });
  });
});

describe("any other address", () => {
  it("is not known in either mode", () => {
    for (const mode of [dev(), prod()]) {
      expect(requestAddress(sentWith({ host: "evil.com" }), mode)).toEqual({
        known: false,
        origin: "http://evil.com",
      });
    }
  });

  it("is not known even when it is the server's own configured host", () => {
    // `request.url` is what the server was told it is, not where the browser
    // went; only the `Host` the request carried is read.
    const request = sentWith({ host: "evil.com" }, "http://localhost:3000/x");
    expect(requestAddress(request, dev())).toEqual({
      known: false,
      origin: "http://evil.com",
    });
  });

  it("is no address at all when the Host carries a user, a path or nothing parsable", () => {
    for (const host of [
      "user@localhost:3000",
      "localhost:3000/evil",
      "localhost:3000?x=1",
      "localhost:3000#x",
      "evil.com\\@localhost",
      "local host",
      "localhost:99999",
      "",
    ]) {
      expect(requestAddress(sentWith({ host }), dev()), host).toEqual({
        known: false,
        origin: null,
      });
    }
  });

  it("is no address at all when the request has no Host", () => {
    expect(requestAddress(new Request(SERVER_URL), dev())).toEqual({
      known: false,
      origin: null,
    });
  });
});

describe("forwarded headers", () => {
  const listed = { allowedOrigins: ["https://cms.example.com"] };
  const forwarded = {
    host: "internal:3000",
    "x-forwarded-host": "cms.example.com",
    "x-forwarded-proto": "https",
  };

  it("are ignored when trustProxy is off", () => {
    expect(requestAddress(sentWith(forwarded), prod(listed))).toEqual({
      known: false,
      origin: "http://internal:3000",
    });
  });

  it("cannot lend a forged host when trustProxy is off", () => {
    const request = sentWith({
      host: "localhost:3000",
      "x-forwarded-host": "evil.com",
    });
    expect(requestAddress(request, dev())).toEqual({
      known: true,
      origin: "http://localhost:3000",
    });
  });

  it("are read when trustProxy is on", () => {
    expect(
      requestAddress(sentWith(forwarded), prod({ ...listed, trustProxy: true }))
    ).toEqual({ known: true, origin: "https://cms.example.com" });
  });

  it("are still judged when trustProxy is on: a forwarded unknown host is not known", () => {
    const request = sentWith({
      host: "cms.example.com",
      "x-forwarded-host": "evil.com",
      "x-forwarded-proto": "https",
    });
    expect(
      requestAddress(request, prod({ ...listed, trustProxy: true }))
    ).toEqual({ known: false, origin: "https://evil.com" });
  });

  it("take the first value of a list, the one the client's nearest proxy set", () => {
    const request = sentWith({
      host: "internal:3000",
      "x-forwarded-host": "cms.example.com, evil.com",
      "x-forwarded-proto": "https, http",
    });
    expect(
      requestAddress(request, prod({ ...listed, trustProxy: true }))
    ).toEqual({ known: true, origin: "https://cms.example.com" });
  });

  it("refuse a forwarded scheme other than http or https", () => {
    const request = sentWith({
      host: "cms.example.com",
      "x-forwarded-proto": "javascript",
    });
    expect(
      requestAddress(request, prod({ ...listed, trustProxy: true }))
    ).toEqual({ known: false, origin: null });
  });

  it("fall back to the Host and the request's scheme when absent", () => {
    expect(
      requestAddress(
        sentWith({ host: "localhost:3005" }),
        dev({ trustProxy: true })
      )
    ).toEqual({ known: true, origin: "http://localhost:3005" });
  });
});
