/**
 * The private addresses a site owner names for one plugin's `ctx.fetch`.
 *
 * Every other private, loopback and internal address stays refused; these
 * tests pin what the owner's naming opens, and what it can never open.
 */
import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import {
  judgeNamedAddress,
  privateHostEntry,
  privateHostEntrySchema,
  type PrivateHostEntry,
} from "../address-rules";
import {
  createPluginFetch,
  type PluginFetchDeps,
  type ResolvedAddress,
} from "../fetch";
import type { SendArgs } from "../transport";

const LAN: ResolvedAddress = { address: "192.168.1.20", family: 4 };
const PUBLIC: ResolvedAddress = { address: "93.184.216.34", family: 4 };

/** The parsed form of entries the tests name, failing loudly on a bad one. */
function named(...entries: string[]): PrivateHostEntry[] {
  return entries.map(text => {
    const parsed = privateHostEntry(text);
    if (!parsed.ok) throw new Error(`fixture entry refused: ${text}`);
    return parsed.entry;
  });
}

function deps(over: Partial<PluginFetchDeps> = {}): PluginFetchDeps {
  return {
    allowlist: ["api.example.com"],
    resolve: vi.fn(async (): Promise<ResolvedAddress[]> => [LAN]),
    send: vi.fn(async () => new Response("ok", { status: 200 })),
    allowLoopback: false,
    privateHosts: named("ollama.lan:11434"),
    ...over,
  };
}

/** The refusal rule that fired, or "not-refused". */
async function refusalOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (err) {
    if (NextlyError.is(err)) {
      const ctx = err.logContext as { reason?: string; rule?: string };
      return ctx.rule ?? ctx.reason ?? "no-reason";
    }
    throw err;
  }
  return "not-refused";
}

/** What the transport was asked to send, call by call. */
function sent(d: PluginFetchDeps): SendArgs[] {
  return (d.send as ReturnType<typeof vi.fn>).mock.calls.map(
    call => call[0] as SendArgs
  );
}

describe("an owner's entry: what it may name", () => {
  it.each([
    ["localhost:11434", "localhost", 11434],
    ["ollama", "ollama", undefined],
    ["LM-Studio.LAN:1234", "lm-studio.lan", 1234],
    ["192.168.1.20:11434", "192.168.1.20", 11434],
    ["10.0.0.5", "10.0.0.5", undefined],
    ["172.16.4.2:8080", "172.16.4.2", 8080],
    ["127.0.0.1:1234", "127.0.0.1", 1234],
    ["[fd12::5]:11434", "[fd12::5]", 11434],
    ["[FD12:0:0::5]", "[fd12::5]", undefined],
    ["[::1]:8080", "[::1]", 8080],
  ])("accepts %s", (text, host, port) => {
    const parsed = privateHostEntry(text);
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.entry).toEqual(
      port === undefined ? { host } : { host, port }
    );
  });

  it.each([
    // No wildcards, ranges, CIDR, schemes, paths or credentials.
    ["*.lan"],
    ["*"],
    ["10.0.0.0/8"],
    ["10.0.0.1-10.0.0.9"],
    ["http://10.0.0.5"],
    ["10.0.0.5/v1"],
    ["user@10.0.0.5"],
    [" ollama"],
    [""],
    // A port outside 1-65535.
    ["10.0.0.5:0"],
    ["10.0.0.5:70000"],
    // A port with a leading zero reads as another number to some parsers.
    ["10.0.0.5:01143"],
    // IPv6 must be bracketed, and carries no zone.
    ["fd12::5"],
    ["[fe80::1%en0]"],
    // An address must be written plainly, as four decimal numbers.
    ["0x7f000001"],
    ["127.1"],
    ["2130706433"],
    // A public address is not what this setting is for.
    ["8.8.8.8"],
    ["[2606:4700::1111]"],
    // Internal, but not loopback or private: carrier-grade NAT, where
    // Alibaba Cloud's metadata service (100.100.100.200) sits.
    ["100.64.0.1"],
    ["100.100.100.200"],
    ["224.0.0.1"],
  ])("refuses %s", text => {
    const parsed = privateHostEntry(text);
    expect(parsed.ok).toBe(false);
  });

  it.each([
    ["169.254.169.254"],
    ["169.254.0.1:80"],
    ["[fe80::1]"],
    ["[fd00:ec2::254]"],
    ["[fd00:ec2:0::254]:80"],
    // The whole of each cloud's IPv6 metadata prefix, not one address:
    // AWS fd00:ec2::/32, Google Cloud fd20:ce::/32, Oracle Cloud fd00:c1::/32.
    ["[fd00:ec2::1]"],
    ["[fd20:ce::254]"],
    ["[fd20:ce:1::1]:80"],
    ["[fd00:c1::a9fe:a9fe]"],
    ["100.100.100.200"],
    ["0.0.0.0"],
    ["[::]"],
    ["[::ffff:169.254.169.254]"],
  ])("refuses the metadata, link-local or unspecified %s", text => {
    const parsed = privateHostEntry(text);
    expect(parsed.ok).toBe(false);
    // Said as what it is, so an owner reading the start error is not sent
    // looking for a typo.
    expect(parsed.ok === false && parsed.problem).toMatch(/never reachable/);
  });
});

describe("the verdict on an address reached through a named entry", () => {
  it.each([
    ["192.168.1.20"],
    ["10.0.0.5"],
    ["127.0.0.1"],
    ["::1"],
    ["fd12::5"],
    // The neighbours of the metadata prefixes stay ordinary unique-local.
    ["fd00:ec3::1"],
    ["fd20:cf::254"],
    ["fd00:c2::1"],
    ["93.184.216.34"],
  ])("allows %s", address => {
    expect(judgeNamedAddress(address).allowed).toBe(true);
  });

  it.each([
    ["169.254.169.254", "link-local"],
    ["fe80::1", "link-local"],
    ["fd00:ec2::254", "metadata"],
    ["fd00:ec2:ffff::1", "metadata"],
    ["fd20:ce::254", "metadata"],
    ["fd00:c1::a9fe:a9fe", "metadata"],
    ["0.0.0.0", "unspecified"],
    ["::", "unspecified"],
    ["::ffff:169.254.169.254", "link-local"],
    ["100.100.100.200", "carrier-nat"],
    ["224.0.0.1", "multicast"],
  ])("still refuses %s as %s", (address, rule) => {
    const verdict = judgeNamedAddress(address);
    expect(verdict.allowed === false && verdict.reason).toBe(rule);
  });
});

describe("ctx.fetch and a named private host", () => {
  it("reaches the named host and port over plain http", async () => {
    const d = deps();
    const res = await createPluginFetch(d)("http://ollama.lan:11434/api/tags");
    expect(res.status).toBe(200);
    expect(sent(d)[0].address).toEqual(LAN);
  });

  it("refuses the same host on a port the owner did not name", async () => {
    expect(
      await refusalOf(() =>
        createPluginFetch(deps())("https://ollama.lan:8080/api/tags")
      )
    ).toBe("outbound-host-not-declared");
  });

  it("gives the manifest's own hosts nothing new: a private answer stays refused", async () => {
    // Condition: only the owner opens a private address. A host the
    // plugin declared that answers privately is refused as before.
    const d = deps({ resolve: async () => [LAN] });
    expect(
      await refusalOf(() => createPluginFetch(d)("https://api.example.com/x"))
    ).toBe("private");
  });

  it.each([
    [{ address: "169.254.169.254", family: 4 as const }, "link-local"],
    [{ address: "fd00:ec2::254", family: 6 as const }, "metadata"],
    [{ address: "fd20:ce::254", family: 6 as const }, "metadata"],
    [{ address: "fd00:c1::a9fe:a9fe", family: 6 as const }, "metadata"],
    [{ address: "100.100.100.200", family: 4 as const }, "carrier-nat"],
    [{ address: "fe80::1", family: 6 as const }, "link-local"],
    [{ address: "0.0.0.0", family: 4 as const }, "unspecified"],
  ])("refuses a named hostname that resolves to %o", async (answer, rule) => {
    const d = deps({ resolve: async () => [answer] });
    expect(
      await refusalOf(() => createPluginFetch(d)("http://ollama.lan:11434/x"))
    ).toBe(rule);
    expect(d.send).not.toHaveBeenCalled();
  });

  it("refuses a named hostname when any one answer is metadata", async () => {
    const d = deps({
      resolve: async () => [LAN, { address: "169.254.169.254", family: 4 }],
    });
    expect(
      await refusalOf(() => createPluginFetch(d)("http://ollama.lan:11434/x"))
    ).toBe("link-local");
  });
});

describe("pinning to the checked address", () => {
  it("resolves once and sends to the address it judged", async () => {
    const resolve = vi.fn(async (): Promise<ResolvedAddress[]> => [LAN]);
    const d = deps({ resolve });
    await createPluginFetch(d)("http://ollama.lan:11434/api/tags");
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(sent(d)).toHaveLength(1);
    expect(sent(d)[0].address).toEqual(LAN);
    expect(sent(d)[0].url.hostname).toBe("ollama.lan");
  });

  it("looks an IPv6 literal up without its brackets, and pins that answer", async () => {
    const resolve = vi.fn(
      async (): Promise<ResolvedAddress[]> => [
        { address: "fd12::5", family: 6 },
      ]
    );
    const d = deps({ resolve, privateHosts: named("[fd12::5]:11434") });
    await createPluginFetch(d)("http://[fd12::5]:11434/api/tags");
    expect(resolve).toHaveBeenCalledWith("fd12::5");
    expect(sent(d)[0].address).toEqual({ address: "fd12::5", family: 6 });
  });
});

describe("a redirect from a named host", () => {
  function redirectingTo(location: string, over: Partial<PluginFetchDeps>) {
    return deps({
      send: vi.fn(
        async () => new Response(null, { status: 302, headers: { location } })
      ),
      ...over,
    });
  }

  it.each([
    ["https://10.0.0.9:11434/x", "outbound-host-not-declared"],
    ["http://10.0.0.9:11434/x", "outbound-scheme"],
    ["https://ollama.lan:8443/x", "outbound-host-not-declared"],
  ])("is refused when it points at the unnamed %s", async (location, rule) => {
    const d = redirectingTo(location, {});
    expect(
      await refusalOf(() => createPluginFetch(d)("http://ollama.lan:11434/x"))
    ).toBe(rule);
    // The first hop went out; the redirect did not.
    expect(d.send).toHaveBeenCalledTimes(1);
  });

  it("is refused when it points at the metadata service", async () => {
    const d = redirectingTo("https://169.254.169.254/latest/meta-data", {});
    expect(
      await refusalOf(() => createPluginFetch(d)("http://ollama.lan:11434/x"))
    ).toBe("outbound-host-not-declared");
  });

  it("is refused when a declared host it points at answers privately", async () => {
    const resolve = vi.fn(async (): Promise<ResolvedAddress[]> => [LAN]);
    const d = redirectingTo("https://api.example.com/x", { resolve });
    expect(
      await refusalOf(() => createPluginFetch(d)("http://ollama.lan:11434/x"))
    ).toBe("private");
  });

  it("is refused when it keeps plain http to an unnamed host", async () => {
    const d = redirectingTo("http://api.example.com/x", {
      resolve: async () => [PUBLIC],
    });
    expect(
      await refusalOf(() => createPluginFetch(d)("http://ollama.lan:11434/x"))
    ).toBe("outbound-scheme");
  });
});

describe("plain http", () => {
  it("is refused for a declared host that is not named", async () => {
    const d = deps({ resolve: async () => [PUBLIC] });
    expect(
      await refusalOf(() => createPluginFetch(d)("http://api.example.com/x"))
    ).toBe("outbound-scheme");
  });

  it("is refused for a named hostname that answers with a public address", async () => {
    // Plain http is for a private entry: a named name that answers on the
    // public internet keeps the https rule.
    const d = deps({ resolve: async () => [PUBLIC] });
    expect(
      await refusalOf(() => createPluginFetch(d)("http://ollama.lan:11434/x"))
    ).toBe("outbound-scheme");
    expect(d.send).not.toHaveBeenCalled();
  });

  it("is not needed: https to a named private host is allowed too", async () => {
    const d = deps({ privateHosts: named("ollama.lan:443") });
    const res = await createPluginFetch(d)("https://ollama.lan/api/tags");
    expect(res.status).toBe(200);
  });

  it("leaves the development localhost allowance as it was", async () => {
    const d = deps({
      allowlist: ["localhost"],
      allowLoopback: true,
      privateHosts: [],
      resolve: async () => [{ address: "127.0.0.1", family: 4 }],
    });
    const res = await createPluginFetch(d)("http://localhost:39123/x");
    expect(res.status).toBe(200);
  });
});

describe("an entry the parser cannot spell", () => {
  it("is refused, never thrown, at the config boundary", () => {
    // URL parsing throws on an embedded IPv4 with a leading zero; the
    // refusal is the ordinary one rather than a bare TypeError.
    expect(privateHostEntry("[::ffff:010.0.0.1]").ok).toBe(false);
    const parsed = privateHostEntrySchema.safeParse("[::ffff:010.0.0.1]");
    expect(parsed.success).toBe(false);
  });
});

describe("matching a named host", () => {
  it.each([
    ["https://ollama.lan.evil.com:11434/x"],
    ["https://xollama.lan:11434/x"],
    ["https://lan:11434/x"],
  ])("is exact: %s is not ollama.lan", async input => {
    expect(await refusalOf(() => createPluginFetch(deps())(input))).toBe(
      "outbound-host-not-declared"
    );
  });
});

describe("an entry without a port", () => {
  const nas = () =>
    deps({ privateHosts: named("nas.lan"), resolve: async () => [LAN] });

  it("opens port 80, for a plain-http service", async () => {
    const d = nas();
    expect(
      await refusalOf(() => createPluginFetch(d)("http://nas.lan/status"))
    ).toBe("not-refused");
  });

  it("does not open 443, another service on the same machine", async () => {
    expect(
      await refusalOf(() => createPluginFetch(nas())("https://nas.lan/admin"))
    ).toBe("outbound-host-not-declared");
  });

  it("refuses a redirect from http to https on the same host", async () => {
    const d = deps({
      privateHosts: named("nas.lan"),
      resolve: async () => [LAN],
      send: vi.fn(
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://nas.lan/admin" },
          })
      ),
    });
    expect(await refusalOf(() => createPluginFetch(d)("http://nas.lan/"))).toBe(
      "outbound-host-not-declared"
    );
    expect(d.send).toHaveBeenCalledTimes(1);
  });
});

describe("a redirect INTO a named host", () => {
  /** A fetch whose first answer redirects to `location`, then answers ok. */
  function firstRedirectsTo(location: string, privateHosts: string[]) {
    let calls = 0;
    return deps({
      privateHosts: named(...privateHosts),
      resolve: async host => (host === "api.example.com" ? [PUBLIC] : [LAN]),
      send: vi.fn(async () => {
        calls += 1;
        return calls === 1
          ? new Response(null, { status: 307, headers: { location } })
          : new Response("ok", { status: 200 });
      }),
    });
  }

  it("is refused from a public host over plain http", async () => {
    // The pivot: a public, declared host sending the plugin into the LAN.
    const d = firstRedirectsTo("http://ollama.lan:11434/api", [
      "ollama.lan:11434",
    ]);
    expect(
      await refusalOf(() => createPluginFetch(d)("https://api.example.com/x"))
    ).toBe("outbound-scheme");
    expect(d.send).toHaveBeenCalledTimes(1);
  });

  it("is refused from a public host over https too", async () => {
    const d = firstRedirectsTo("https://ollama.lan/api", ["ollama.lan:443"]);
    expect(
      await refusalOf(() => createPluginFetch(d)("https://api.example.com/x"))
    ).toBe("outbound-host-not-declared");
    expect(d.send).toHaveBeenCalledTimes(1);
  });

  it("is refused from a named host that resolved to a public address", async () => {
    // Naming a host is not what makes it private: a named name answering
    // publicly is a public origin, and its redirect into the LAN is the same
    // pivot as a declared public host's.
    let calls = 0;
    const d = deps({
      privateHosts: named("model.example.com:443", "localhost:11434"),
      resolve: async host =>
        host === "model.example.com"
          ? [PUBLIC]
          : [{ address: "127.0.0.1", family: 4 }],
      send: vi.fn(async () => {
        calls += 1;
        return calls === 1
          ? new Response(null, {
              status: 307,
              headers: { location: "http://localhost:11434/" },
            })
          : new Response("ok", { status: 200 });
      }),
    });
    expect(
      await refusalOf(() =>
        createPluginFetch(d)("https://model.example.com/start")
      )
    ).not.toBe("not-refused");
    expect(d.send).toHaveBeenCalledTimes(1);
  });

  it("is followed from a named host (the control)", async () => {
    const d = firstRedirectsTo("http://ollama.lan:11434/v2", [
      "ollama.lan:11434",
    ]);
    expect(
      await refusalOf(() => createPluginFetch(d)("http://ollama.lan:11434/v1"))
    ).toBe("not-refused");
    expect(d.send).toHaveBeenCalledTimes(2);
  });
});

describe("a redirect to a host that resolves to the metadata service", () => {
  const metadata = [{ address: "169.254.169.254", family: 4 as const }];

  it.each([
    // A declared host, and a named one: each gets past the host check, so
    // what refuses it is the rule on the ADDRESS.
    ["https://api.example.com/latest", ["ollama.lan:11434"], "api.example.com"],
    ["http://meta.lan/latest", ["ollama.lan:11434", "meta.lan"], "meta.lan"],
  ])(
    "is refused by the address rule: %s",
    async (location, privateHosts, target) => {
      const d = deps({
        privateHosts: named(...privateHosts),
        resolve: async host => (host === target ? metadata : [LAN]),
        send: vi.fn(
          async () => new Response(null, { status: 302, headers: { location } })
        ),
      });
      expect(
        await refusalOf(() => createPluginFetch(d)("http://ollama.lan:11434/x"))
      ).toBe("link-local");
      expect(d.send).toHaveBeenCalledTimes(1);
    }
  );
});
