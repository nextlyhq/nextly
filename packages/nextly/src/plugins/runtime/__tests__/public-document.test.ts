/**
 * `ctx.publicDocuments.fetch`: one GET over https to a judged address, and
 * nothing else.
 *
 * Two halves. The first injects the resolver and the sender, so every refusal
 * is asserted by value together with what it must NOT do (resolve, send).
 * The second drives the real transport against a local `node:http` server,
 * because a redirect not being followed, a body cut at its limit, a stall
 * ending at the deadline and the headers on the wire are all things only the
 * transport produces: a fake sender would agree with whatever the test said.
 * The second half reaches the local server only by rewriting where the
 * judged request goes, after the helper has judged it.
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import type { ResolvedAddress } from "../fetch";
import {
  createPublicDocuments,
  PUBLIC_DOCUMENT_LIMITS,
  type PublicDocumentDeps,
} from "../public-document";
import { sendVetted, type SendArgs } from "../transport";

const PUBLIC: ResolvedAddress = { address: "93.184.216.34", family: 4 };
const PUBLIC_V6: ResolvedAddress = { address: "2606:2800:220:1::1", family: 6 };
const DOC = "https://apps.example.com/client.json";
const UA = "nextly-plugin/@acme/plugin-test";

/** A helper whose resolver answers `answers` and whose sender answers 200. */
function helper(over: Partial<PublicDocumentDeps> = {}) {
  const deps: PublicDocumentDeps = {
    resolve: vi.fn(async (): Promise<ResolvedAddress[]> => [PUBLIC]),
    send: vi.fn(
      async () =>
        new Response('{"ok":true}', {
          status: 200,
          headers: {
            "content-type": "application/json",
            "cache-control": "max-age=600",
          },
        })
    ),
    userAgent: UA,
    ...over,
  };
  return { deps, documents: createPublicDocuments(deps) };
}

/** The NextlyError a call threw, or a failure when it threw none. */
async function thrown(call: () => Promise<unknown>): Promise<NextlyError> {
  try {
    await call();
  } catch (error) {
    if (NextlyError.is(error)) return error;
    throw error;
  }
  throw new Error("expected the call to throw");
}

describe("a fetch that is allowed", () => {
  it("sends one GET to the address it judged, with Accept and User-Agent only", async () => {
    const now = vi.fn(() => 1_000_000);
    const { deps, documents } = helper({ now });

    const answer = await documents.fetch(DOC);

    expect(answer).toEqual({
      outcome: "answered",
      status: 200,
      contentType: "application/json",
      cacheControl: "max-age=600",
      body: '{"ok":true}',
    });
    expect(deps.resolve).toHaveBeenCalledTimes(1);
    expect(deps.resolve).toHaveBeenCalledWith("apps.example.com");
    expect(deps.send).toHaveBeenCalledTimes(1);
    const sent = vi.mocked(deps.send).mock.calls[0][0];
    // Pinned: the address handed to the transport is the one judged, so
    // nothing resolves the name a second time.
    expect(sent.address).toEqual(PUBLIC);
    expect(sent.url.href).toBe(DOC);
    expect(sent.init).toEqual({
      method: "GET",
      headers: { accept: "application/json", "user-agent": UA },
      redirect: "manual",
    });
    expect(sent.maxBodyBytes).toBe(PUBLIC_DOCUMENT_LIMITS.maxBytes);
    expect(sent.deadlineAt).toBe(1_000_000 + PUBLIC_DOCUMENT_LIMITS.timeoutMs);
  });

  it("sends a lower limit and the caller's Accept as asked", async () => {
    const { deps, documents } = helper({ now: () => 5 });

    await documents.fetch(DOC, {
      accept: "application/jwk-set+json",
      maxBytes: 5120,
      timeoutMs: 5000,
    });

    const sent = vi.mocked(deps.send).mock.calls[0][0];
    expect(sent.init.headers).toEqual({
      accept: "application/jwk-set+json",
      "user-agent": UA,
    });
    expect(sent.maxBodyBytes).toBe(5120);
    expect(sent.deadlineAt).toBe(5005);
  });

  it("accepts port 443 written out", async () => {
    const { deps, documents } = helper();
    const answer = await documents.fetch("https://apps.example.com:443/c.json");
    expect(answer.outcome).toBe("answered");
    expect(deps.send).toHaveBeenCalledTimes(1);
  });

  it("answers a status other than 200 as it came, for the caller to judge", async () => {
    const { documents } = helper({
      send: vi.fn(async () => new Response("gone", { status: 404 })),
    });
    const answer = await documents.fetch(DOC);
    expect(answer).toMatchObject({
      outcome: "answered",
      status: 404,
      body: "gone",
    });
  });

  it("tries the next judged address when one does not connect", async () => {
    const send = vi
      .fn<(request: SendArgs) => Promise<Response>>()
      .mockRejectedValueOnce(
        Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
        })
      )
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const { documents } = helper({
      resolve: vi.fn(async () => [PUBLIC, PUBLIC_V6]),
      send,
    });

    const answer = await documents.fetch(DOC);

    expect(answer.outcome).toBe("answered");
    expect(send.mock.calls.map(([request]) => request.address)).toEqual([
      PUBLIC,
      PUBLIC_V6,
    ]);
  });

  it("allows a public IPv6 address and a translation prefix carrying a public IPv4", async () => {
    // The positive control for the address table below: a rule that refused
    // every IPv6 answer, or every translated one, would pass every refusal.
    for (const address of [
      "2606:2800:220:1::1",
      "64:ff9b::5db8:d822",
      "2002:5db8:d822::1",
    ]) {
      const { documents } = helper({
        resolve: vi.fn(async () => [{ address, family: 6 as const }]),
      });
      expect((await documents.fetch(DOC)).outcome).toBe("answered");
    }
  });
});

describe("an address that is refused before anything is sent", () => {
  it.each([
    ["http://apps.example.com/client.json", "scheme"],
    ["ftp://apps.example.com/client.json", "scheme"],
    ["file:///etc/passwd", "scheme"],
    ["data:application/json,{}", "scheme"],
    ["https://user:secret@apps.example.com/client.json", "url"],
    ["https://user@apps.example.com/client.json", "url"],
    ["not an address", "url"],
    [`https://apps.example.com/${"a".repeat(2048)}`, "url"],
    ["https://apps.example.com:8443/client.json", "port"],
    ["https://apps.example.com:22/client.json", "port"],
  ])("refuses %s as %s", async (url, reason) => {
    const { deps, documents } = helper();

    expect(await documents.fetch(url)).toEqual({ outcome: "refused", reason });
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
  });
});

describe("a name or address this server may not reach", () => {
  // Each row is what a public-looking name resolves to. Every one is refused
  // and none is sent to; the positive controls above show the same path
  // answering for public addresses.
  it.each([
    ["10.0.0.1", 4, "private"],
    ["172.16.5.4", 4, "private"],
    ["192.168.1.20", 4, "private"],
    ["127.0.0.1", 4, "loopback"],
    ["0.0.0.0", 4, "unspecified"],
    ["169.254.169.254", 4, "cloud metadata (link-local)"],
    ["100.100.100.200", 4, "cloud metadata (carrier-grade NAT)"],
    ["100.64.0.1", 4, "carrier-grade NAT"],
    ["224.0.0.1", 4, "multicast"],
    ["::1", 6, "IPv6 loopback"],
    ["::", 6, "IPv6 unspecified"],
    ["fe80::1", 6, "IPv6 link-local"],
    ["fc00::1", 6, "unique-local"],
    ["fd00:ec2::254", 6, "AWS metadata over IPv6"],
    ["fd20:ce::254", 6, "Google Cloud metadata over IPv6"],
    ["fec0::1", 6, "site-local"],
    ["::ffff:10.0.0.1", 6, "IPv4-mapped private"],
    ["::ffff:0:a00:1", 6, "IPv4-translated private"],
    ["::a00:1", 6, "IPv4-compatible private"],
    ["64:ff9b::a00:1", 6, "NAT64 carrying a private IPv4"],
    ["64:ff9b::a9fe:a9fe", 6, "NAT64 carrying the metadata address"],
    ["64:ff9b:1::1", 6, "local-use NAT64"],
    ["2002:a00:1::1", 6, "6to4 carrying a private IPv4"],
    ["2002:7f00:1::1", 6, "6to4 carrying loopback"],
  ])(
    "refuses a name that resolves to %s (%s, %s)",
    async (address, family, _label) => {
      const { deps, documents } = helper({
        resolve: vi.fn(async () => [{ address, family: family as 4 | 6 }]),
      });

      expect(await documents.fetch(DOC)).toEqual({
        outcome: "refused",
        reason: "address",
      });
      expect(deps.send).not.toHaveBeenCalled();
    }
  );

  it("refuses a name when ANY of its answers is internal, sending to none", async () => {
    // A rebinding name answers with a public address for the check and an
    // internal one for the request; refusing the mixed answer is what makes
    // the order the transport would try them in irrelevant.
    const { deps, documents } = helper({
      resolve: vi.fn(async () => [
        PUBLIC,
        { address: "10.0.0.1", family: 4 as const },
      ]),
    });

    expect(await documents.fetch(DOC)).toEqual({
      outcome: "refused",
      reason: "address",
    });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it.each([
    "https://10.0.0.1/client.json",
    "https://127.1/client.json",
    "https://0x7f.0.0.1/client.json",
    "https://2130706433/client.json",
    "https://[::ffff:7f00:1]/client.json",
    "https://[fd00:ec2::254]/client.json",
    "https://169.254.169.254/latest/meta-data/",
  ])("refuses the IP literal in %s without asking the resolver", async url => {
    const { deps, documents } = helper();

    expect(await documents.fetch(url)).toEqual({
      outcome: "refused",
      reason: "address",
    });
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("refuses a real name the system resolver answers with loopback", async () => {
    // Through the operating system's own resolver, not a stand-in: `localhost`
    // resolves to 127.0.0.1 or ::1 on every machine, with no network.
    const { lookup } = await import("node:dns/promises");
    const { deps, documents } = helper({
      resolve: async name =>
        (await lookup(name, { all: true })).map(answer => ({
          address: answer.address,
          family: answer.family as 4 | 6,
        })),
    });

    expect(await documents.fetch("https://localhost/client.json")).toEqual({
      outcome: "refused",
      reason: "address",
    });
    expect(deps.send).not.toHaveBeenCalled();
  });
});

describe("a name that cannot be reached", () => {
  it("is unreachable when the name has no address", async () => {
    const { deps, documents } = helper({ resolve: vi.fn(async () => []) });
    expect(await documents.fetch(DOC)).toEqual({ outcome: "unreachable" });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("is unreachable when the resolver cannot be asked", async () => {
    const { documents } = helper({
      resolve: vi.fn(async () => {
        throw new Error("resolver unreachable");
      }),
    });
    expect(await documents.fetch(DOC)).toEqual({ outcome: "unreachable" });
  });

  it("times out on a resolver that never answers, at the caller's limit", async () => {
    const { deps, documents } = helper({
      resolve: vi.fn(() => new Promise<ResolvedAddress[]>(() => undefined)),
    });
    const started = Date.now();

    expect(await documents.fetch(DOC, { timeoutMs: 50 })).toEqual({
      outcome: "timed-out",
    });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(deps.send).not.toHaveBeenCalled();
  });
});

describe("a call core will not make", () => {
  it.each([
    [{ maxBytes: PUBLIC_DOCUMENT_LIMITS.maxBytes + 1 }, "maxBytes"],
    [{ timeoutMs: PUBLIC_DOCUMENT_LIMITS.timeoutMs + 1 }, "timeoutMs"],
    [{ maxBytes: 0 }, "maxBytes"],
    [{ maxBytes: 1.5 }, "maxBytes"],
    [{ timeoutMs: -1 }, "timeoutMs"],
  ])(
    "refuses the limit in %j, raised or not a count",
    async (options, option) => {
      const { deps, documents } = helper();

      const error = await thrown(() => documents.fetch(DOC, options));

      expect(error.code).toBe("INVALID_INPUT");
      expect(error.logContext).toMatchObject({
        reason: "public-document-options-refused",
        option,
      });
      expect(deps.resolve).not.toHaveBeenCalled();
      expect(deps.send).not.toHaveBeenCalled();
    }
  );

  it("says a raised limit may only be lowered", async () => {
    const { documents } = helper();
    const error = await thrown(() =>
      documents.fetch(DOC, { maxBytes: 10 * 1024 * 1024 })
    );
    expect(error.message).toContain("never raised");
  });

  it.each([
    [{ headers: { authorization: "Bearer x" } }, "headers"],
    [{ method: "POST" }, "method"],
    [{ body: "{}" }, "body"],
    [{ redirect: "follow" }, "redirect"],
    [{ signal: new AbortController().signal }, "signal"],
  ])("refuses the option %j, naming %s", async (options, option) => {
    // An untyped caller can pass anything; a key core does not know is an
    // error rather than a header, method or body that is quietly obeyed.
    const { deps, documents } = helper();

    const error = await thrown(() =>
      documents.fetch(DOC, options as Parameters<typeof documents.fetch>[1])
    );

    expect(error.code).toBe("INVALID_INPUT");
    expect(error.logContext).toMatchObject({ option });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it.each([
    "application/json\r\nCookie: session=1",
    "application/json\nX-Other: 1",
    "",
    "a".repeat(257),
  ])("refuses an Accept that is not one header value: %j", async accept => {
    const { deps, documents } = helper();
    const error = await thrown(() => documents.fetch(DOC, { accept }));
    expect(error.logContext).toMatchObject({ option: "accept" });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("refuses an address that is not a string", async () => {
    const { documents } = helper();
    const error = await thrown(() =>
      documents.fetch(new URL(DOC) as unknown as string)
    );
    expect(error.logContext).toMatchObject({
      reason: "public-document-url-not-string",
    });
  });
});

describe("what a failed send means", () => {
  it.each([
    [
      NextlyError.forbidden({ logContext: { reason: "outbound-timeout" } }),
      { outcome: "timed-out" },
    ],
    [
      NextlyError.forbidden({
        logContext: { reason: "outbound-body-too-large" },
      }),
      { outcome: "too-large" },
    ],
    [
      NextlyError.forbidden({
        logContext: { reason: "outbound-socket-address-mismatch" },
      }),
      { outcome: "refused", reason: "address" },
    ],
    [
      NextlyError.forbidden({
        logContext: { reason: "outbound-bad-response" },
      }),
      { outcome: "unreachable" },
    ],
    [new Error("socket hang up"), { outcome: "unreachable" }],
  ])("answers %s as %j", async (error, answer) => {
    const { documents } = helper({
      send: vi.fn(async () => {
        throw error;
      }),
    });
    expect(await documents.fetch(DOC)).toEqual(answer);
  });
});

describe("on the wire, through the real transport", () => {
  let server: Server | undefined;
  let requests: IncomingHttpHeaders[] = [];

  afterEach(async () => {
    requests = [];
    if (!server) return;
    const closing = server;
    server = undefined;
    closing.closeAllConnections();
    await new Promise<void>(resolve => closing.close(() => resolve()));
  });

  /**
   * A local server, and a helper whose judged request is sent there: the
   * helper resolves and judges a public address as it would in production,
   * and only the transport's destination is moved, to plain http on
   * loopback, which is the one thing a test cannot reach otherwise.
   */
  async function onLocalServer(
    handler: Parameters<typeof createServer>[1]
  ): Promise<ReturnType<typeof createPublicDocuments>> {
    server = createServer((req, res) => {
      requests.push(req.headers);
      handler(req, res);
    });
    await new Promise<void>(resolve =>
      server?.listen(0, "127.0.0.1", () => resolve())
    );
    const { port } = server.address() as AddressInfo;
    return createPublicDocuments({
      resolve: async () => [PUBLIC],
      send: args =>
        sendVetted({
          ...args,
          url: new URL(
            `${args.url.pathname}${args.url.search}`,
            `http://127.0.0.1:${String(port)}`
          ),
          address: { address: "127.0.0.1", family: 4 },
        }),
      userAgent: UA,
    });
  }

  it("reads a document, with only Accept, User-Agent and the transport's own headers sent", async () => {
    const documents = await onLocalServer((_req, res) => {
      res.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "public, max-age=300",
      });
      res.end('{"client_id":"x"}');
    });

    const answer = await documents.fetch(DOC);

    expect(answer).toEqual({
      outcome: "answered",
      status: 200,
      contentType: "application/json",
      cacheControl: "public, max-age=300",
      body: '{"client_id":"x"}',
    });
    expect(requests).toHaveLength(1);
    expect(Object.keys(requests[0]).sort()).toEqual([
      "accept",
      "accept-encoding",
      "connection",
      "host",
      "user-agent",
    ]);
    expect(requests[0].accept).toBe("application/json");
    expect(requests[0]["user-agent"]).toBe(UA);
  });

  it.each([301, 302, 303, 307, 308, 300, 304])(
    "refuses a %i and never follows it",
    async status => {
      const documents = await onLocalServer((_req, res) => {
        res.writeHead(status, { location: "https://elsewhere.example/doc" });
        res.end();
      });

      expect(await documents.fetch(DOC)).toEqual({
        outcome: "refused",
        reason: "redirect",
      });
      // One request: the redirect was answered as refused, not followed.
      expect(requests).toHaveLength(1);
    }
  );

  it("refuses a body past the caller's limit as too large", async () => {
    const documents = await onLocalServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ pad: "x".repeat(6 * 1024) }));
    });

    expect(await documents.fetch(DOC, { maxBytes: 5120 })).toEqual({
      outcome: "too-large",
    });
  });

  it("refuses a body past the default limit as too large", async () => {
    const documents = await onLocalServer((_req, res) => {
      res.end("x".repeat(PUBLIC_DOCUMENT_LIMITS.maxBytes + 1));
    });

    expect(await documents.fetch(DOC)).toEqual({ outcome: "too-large" });
  });

  it("times out on a server that never answers, at the caller's limit", async () => {
    const documents = await onLocalServer(() => undefined);
    const started = Date.now();

    expect(await documents.fetch(DOC, { timeoutMs: 200 })).toEqual({
      outcome: "timed-out",
    });
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
