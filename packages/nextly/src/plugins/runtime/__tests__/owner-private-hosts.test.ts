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
    // Internal, but not loopback or private.
    ["100.64.0.1"],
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
    ["0.0.0.0"],
    ["[::]"],
    ["[::ffff:169.254.169.254]"],
  ])("refuses the metadata, link-local or unspecified %s", text => {
    const parsed = privateHostEntry(text);
    expect(parsed.ok).toBe(false);
    // Said as what it is, so an owner reading the start error is not sent
    // looking for a typo.
    expect(parsed.ok === false && parsed.problem).toMatch(
      /never reachable|link-local|unspecified|metadata/
    );
  });
});

describe("the verdict on an address reached through a named entry", () => {
  it.each([
    ["192.168.1.20"],
    ["10.0.0.5"],
    ["127.0.0.1"],
    ["::1"],
    ["fd12::5"],
    ["93.184.216.34"],
  ])("allows %s", address => {
    expect(judgeNamedAddress(address).allowed).toBe(true);
  });

  it.each([
    ["169.254.169.254", "link-local"],
    ["fe80::1", "link-local"],
    ["fd00:ec2::254", "metadata"],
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
