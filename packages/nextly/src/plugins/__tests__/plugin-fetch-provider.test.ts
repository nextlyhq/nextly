/**
 * How one plugin's `ctx.fetch` resolves names, and when it may reach
 * localhost.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ lookup }));
// The transport is replaced so a request the vetting lets through is
// recorded rather than sent: what these tests judge is which address the
// vetting hands it, never a real socket.
const sendVetted = vi.hoisted(() =>
  vi.fn(async () => new Response("ok", { status: 200 }))
);
vi.mock("../runtime/transport", () => ({ sendVetted }));

import { NextlyError } from "../../errors/nextly-error";
import type { PluginDefinition } from "../plugin-context";
import { checkPluginPackageDeclaration } from "../declaration";
import { createPluginFetchFor } from "../plugin-fetch-provider";

function plugin(outbound?: string[]): PluginDefinition {
  return {
    name: "@acme/p",
    version: "1.0.0",
    nextly: ">=0.0.1",
    ...(outbound === undefined ? {} : { capabilities: { net: { outbound } } }),
  } as PluginDefinition;
}

async function reasonOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    if (NextlyError.is(error)) {
      return String((error.logContext as { reason?: string }).reason);
    }
    throw error;
  }
  return "not-refused";
}

function dnsError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

afterEach(() => {
  lookup.mockReset();
  sendVetted.mockClear();
  vi.unstubAllEnvs();
});

describe("name resolution", () => {
  it("asks the system resolver for every address", async () => {
    // Querying DNS directly skipped /etc/hosts and container host aliases.
    lookup.mockResolvedValue([{ address: "10.0.0.5", family: 4 }]);
    const fetch = createPluginFetchFor(plugin(["api.example.com"]));

    // The answer is private, so vetting refuses it — proving the resolver's
    // answer is the one judged.
    await reasonOf(fetch!("https://api.example.com/x"));
    expect(lookup).toHaveBeenCalledWith("api.example.com", {
      all: true,
      verbatim: true,
    });
  });

  it("reports a name that does not exist as unresolved", async () => {
    lookup.mockRejectedValue(dnsError("ENOTFOUND"));
    const fetch = createPluginFetchFor(plugin(["api.example.com"]));
    expect(await reasonOf(fetch!("https://api.example.com/x"))).toBe(
      "outbound-unresolved"
    );
  });

  it("reports a resolver failure as what it is, not as a missing name", async () => {
    // Every failure, timeouts included, read as "no such name", which sends
    // an operator looking for a typo in a manifest that is correct.
    lookup.mockRejectedValue(dnsError("ETIMEOUT"));
    const fetch = createPluginFetchFor(plugin(["api.example.com"]));
    expect(await reasonOf(fetch!("https://api.example.com/x"))).toBe(
      "outbound-dns-failed"
    );
  });
});

describe("the development-only loopback exception", () => {
  it.each([[""], ["production"], ["staging"]])(
    'is closed when NODE_ENV is "%s"',
    async mode => {
      // Core reads an unset NODE_ENV as development; a deployment that never
      // set it let a manifest's `localhost` reach local ports.
      vi.stubEnv("NODE_ENV", mode);
      const fetch = createPluginFetchFor(plugin(["localhost"]));
      expect(await reasonOf(fetch!("http://localhost:3999/x"))).toBe(
        "outbound-scheme"
      );
      expect(lookup).not.toHaveBeenCalled();
    }
  );

  it.each([["development"], ["test"]])(
    'is open when NODE_ENV is "%s"',
    async mode => {
      // The control: the exception exists for a fake provider in a test
      // suite. Past the scheme check, the name is resolved.
      vi.stubEnv("NODE_ENV", mode);
      lookup.mockRejectedValue(dnsError("ENOTFOUND"));
      const fetch = createPluginFetchFor(plugin(["localhost"]));
      expect(await reasonOf(fetch!("http://localhost:3999/x"))).toBe(
        "outbound-unresolved"
      );
    }
  );
});

describe("a package declaration that claims more than the definition", () => {
  it("does not widen the hosts ctx.fetch may reach", async () => {
    // The declaration is a promise compared with the definition, never a
    // grant: `ctx.fetch` is made from the definition alone, so a host only
    // the package.json names stays refused, and the comparison names it.
    const definition = plugin(["api.example.com"]);
    const manifest = {
      name: "@acme/p",
      nextly: {
        format: 1,
        core: ">=0.0.1",
        databases: ["sqlite"],
        access: { outbound: ["api.example.com", "evil.example.org"] },
      },
    };
    expect(checkPluginPackageDeclaration(manifest, definition)).toEqual([
      'The declaration lists the outbound host "evil.example.org", which the plugin\'s definition does not have.',
    ]);

    lookup.mockRejectedValue(dnsError("ENOTFOUND"));
    const fetch = createPluginFetchFor(definition);
    expect(await reasonOf(fetch!("https://evil.example.org/x"))).toBe(
      "outbound-host-not-declared"
    );
    // The control: the host both sides name gets past the host check to
    // name resolution, so the refusal above is the host check's.
    expect(await reasonOf(fetch!("https://api.example.com/x"))).toBe(
      "outbound-unresolved"
    );
  });
});

describe("the site owner's private hosts", () => {
  const OLLAMA = "localhost:11434";

  it.each([["development"], ["production"]])(
    'reach a named loopback host over http when NODE_ENV is "%s"',
    async mode => {
      vi.stubEnv("NODE_ENV", mode);
      lookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
      const fetch = createPluginFetchFor(plugin(["api.example.com"]), [OLLAMA]);

      expect(await reasonOf(fetch!("http://localhost:11434/api/tags"))).toBe(
        "not-refused"
      );
      // Pinned: the transport is handed the address the vetting judged.
      expect(sendVetted).toHaveBeenCalledTimes(1);
      expect(sendVetted.mock.calls[0]).toEqual([
        expect.objectContaining({
          address: { address: "127.0.0.1", family: 4 },
        }),
      ]);
    }
  );

  it("keep production closed to a loopback port the owner did not name", async () => {
    vi.stubEnv("NODE_ENV", "production");
    lookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    const fetch = createPluginFetchFor(plugin(["localhost"]), [OLLAMA]);
    // The manifest's `localhost` is the development-only exception, still
    // closed in production; only the named port is open.
    expect(await reasonOf(fetch!("http://localhost:3999/x"))).toBe(
      "outbound-scheme"
    );
    expect(sendVetted).not.toHaveBeenCalled();
  });

  it.each([["development"], ["production"]])(
    'refuse a named host that resolves to the metadata service when NODE_ENV is "%s"',
    async mode => {
      vi.stubEnv("NODE_ENV", mode);
      lookup.mockResolvedValue([{ address: "169.254.169.254", family: 4 }]);
      const fetch = createPluginFetchFor(plugin([]), ["ollama.lan:11434"]);
      expect(await reasonOf(fetch!("http://ollama.lan:11434/x"))).toBe(
        "outbound-address-refused"
      );
      expect(sendVetted).not.toHaveBeenCalled();
    }
  );

  it("give no ctx.fetch to a plugin whose manifest does not declare net.outbound", () => {
    expect(createPluginFetchFor(plugin(), [OLLAMA])).toBeUndefined();
  });

  it("give ctx.fetch to a plugin declaring an empty net.outbound, for the named hosts only", async () => {
    vi.stubEnv("NODE_ENV", "production");
    lookup.mockResolvedValue([{ address: "192.168.1.20", family: 4 }]);
    const fetch = createPluginFetchFor(plugin([]), ["192.168.1.20:11434"]);
    expect(await reasonOf(fetch!("http://192.168.1.20:11434/api"))).toBe(
      "not-refused"
    );
    expect(await reasonOf(fetch!("https://api.example.com/x"))).toBe(
      "outbound-host-not-declared"
    );
    // The control: an empty list with nothing named is still no fetch.
    expect(createPluginFetchFor(plugin([]))).toBeUndefined();
  });

  it("refuse an entry the owner's rules do not accept, however it arrived", () => {
    expect(() => createPluginFetchFor(plugin([]), ["169.254.169.254"])).toThrow(
      NextlyError
    );
  });
});

describe("the time limit the manifest declares", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A plugin calling api.example.com, with `net` extended by `extra`. */
  function timed(extra: Record<string, unknown>): PluginDefinition {
    return {
      ...plugin(),
      capabilities: { net: { outbound: ["api.example.com"], ...extra } },
    } as PluginDefinition;
  }

  /** The deadline the transport was handed, in ms from the frozen clock. */
  async function sentDeadline(definition: PluginDefinition): Promise<number> {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T00:00:00Z"));
    lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    await createPluginFetchFor(definition)!("https://api.example.com/x");
    const [args] = sendVetted.mock.calls[0] as unknown as [
      { deadlineAt: number },
    ];
    return args.deadlineAt - Date.now();
  }

  it("is 30 seconds when the manifest declares none", async () => {
    expect(await sentDeadline(plugin(["api.example.com"]))).toBe(30_000);
  });

  it("is the declared number of seconds", async () => {
    expect(await sentDeadline(timed({ timeoutSeconds: 120 }))).toBe(120_000);
  });

  it("is refused when it is out of bounds, however the manifest arrived", () => {
    // The start refuses this first; a definition reaching ctx.fetch by
    // another path is held to the same bound rather than trusted.
    let reason: unknown;
    try {
      createPluginFetchFor(timed({ timeoutSeconds: 3_600 }));
    } catch (error) {
      reason = NextlyError.is(error)
        ? (error.logContext as { reason?: string }).reason
        : error;
    }
    expect(reason).toBe("outbound-timeout-invalid");
  });
});
