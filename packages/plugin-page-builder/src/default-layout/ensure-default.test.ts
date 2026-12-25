/**
 * A fresh site's starter seed, onto the site's default header and footer:
 * made once, claimed between racing runs, chosen through the settings' one
 * marked write, and taken back when a step after the components fails.
 *
 * The components themselves are made by `starter-seed`, tested on its own;
 * here they are stood in for, so each step's order is what is asserted.
 */
import { describe, expect, it, vi } from "vitest";

const made = vi.hoisted(() => ({
  created: [] as string[],
  removed: [] as string[][],
}));
vi.mock("./starter-seed", () => ({
  createStarterComponents: vi.fn(async () => {
    made.created.push("header", "footer");
    return {
      header: { id: "starter-h", fingerprint: "h1" },
      footer: { id: "starter-f", fingerprint: "f1" },
    };
  }),
  removeStarterComponents: vi.fn(async (_deps: unknown, ids: string[]) => {
    made.removed.push(ids);
  }),
}));

import { ensureDefaultLayout, type EnsureDefaultDeps } from "./ensure-default";
import type { StarterClaim, StarterRecord } from "./starter-record";

/** A site in memory: its settings, its starter's record and what was written. */
function site(options: {
  settings?: Record<string, unknown>;
  claim?: StarterClaim | null;
  /** The claim's insert loses to another run's. */
  loseClaim?: boolean;
  /** The settings write fails. */
  failWrite?: boolean;
  starter?: false;
  now?: Date;
}) {
  made.created = [];
  made.removed = [];
  const written: Record<string, unknown>[] = [];
  const claimed: StarterRecord[] = [];
  const released: StarterRecord[] = [];
  const deps: EnsureDefaultDeps = {
    nextly: {
      findSingle: vi.fn(async () => options.settings ?? null),
      updateSingle: vi.fn(
        async ({ data }: { data: Record<string, unknown> }) => {
          if (options.failWrite === true) throw new Error("settings refused");
          written.push(data);
          return {};
        }
      ),
    } as never,
    slugs: { settings: "page-builder-settings" },
    pagesSlug: "pages",
    warn: () => {},
    ...(options.now === undefined ? {} : { now: () => options.now as Date }),
    ...(options.starter === false
      ? {}
      : {
          starter: {
            components: "components",
            removeComponent: async () => {},
            record: {
              read: async () => null,
              readClaim: async () => options.claim ?? null,
              claim: async (record: StarterRecord) => {
                if (options.loseClaim === true) return false;
                claimed.push(record);
                return true;
              },
              release: async (record: StarterRecord) => {
                released.push(record);
              },
            },
          },
        }),
  };
  return { deps, written, claimed, released };
}

const RECORD: StarterRecord = {
  header: { id: "starter-h", fingerprint: "h1" },
  footer: { id: "starter-f", fingerprint: "f1" },
};

describe("a fresh site's starter seed", () => {
  it("makes the starter, claims it and chooses it as both of the site's defaults", async () => {
    const s = site({});
    expect(await ensureDefaultLayout(s.deps)).toBe("seeded");
    expect(made.created).toEqual(["header", "footer"]);
    expect(s.claimed).toEqual([RECORD]);
    expect(s.written).toEqual([
      {
        defaultHeader: "starter-h",
        noDefaultHeader: false,
        defaultFooter: "starter-f",
        noDefaultFooter: false,
        // Settings never stored are set whatever is there.
        _overwrite: true,
      },
    ]);
  });

  it("seeds nothing on a site whose starter was made before, once and for good", async () => {
    const s = site({ claim: { record: "made", claimedAt: null } });
    expect(await ensureDefaultLayout(s.deps)).toBe("kept");
    expect(made.created).toEqual([]);
    expect(s.written).toEqual([]);
  });

  it("seeds nothing over a header or footer the site chose itself, None among them", async () => {
    const s = site({ settings: { noDefaultFooter: true } });
    expect(await ensureDefaultLayout(s.deps)).toBe("kept");
    expect(made.created).toEqual([]);
    expect(s.written).toEqual([]);
  });

  it("seeds nothing where the site draws its own header and footer", async () => {
    const s = site({ starter: false });
    expect(await ensureDefaultLayout(s.deps)).toBe("kept");
    expect(made.created).toEqual([]);
  });

  it("removes what it made and stops when another run claimed the starter first", async () => {
    const s = site({ loseClaim: true });
    expect(await ensureDefaultLayout(s.deps)).toBe("kept");
    expect(made.removed).toEqual([["starter-h", "starter-f"]]);
    expect(s.written).toEqual([]);
  });

  it("takes back its claim and its components, and fails, when the settings write fails", async () => {
    const s = site({ failWrite: true });
    await expect(ensureDefaultLayout(s.deps)).rejects.toThrow(
      "settings refused"
    );
    expect(s.released).toEqual([RECORD]);
    expect(made.removed).toEqual([["starter-h", "starter-f"]]);
  });

  it("leaves a run still finishing alone, and chooses a stopped run's starter once it is past its grace", async () => {
    const claimedAt = new Date("2026-12-16T00:00:00Z");
    const finishing = site({
      claim: { record: RECORD, claimedAt },
      now: new Date("2026-12-16T00:01:00Z"),
    });
    expect(await ensureDefaultLayout(finishing.deps)).toBe("kept");
    expect(finishing.written).toEqual([]);

    const stopped = site({
      claim: { record: RECORD, claimedAt },
      now: new Date("2026-12-16T00:10:00Z"),
    });
    expect(await ensureDefaultLayout(stopped.deps)).toBe("adopted");
    expect(made.created).toEqual([]);
    expect(stopped.written).toEqual([
      expect.objectContaining({
        defaultHeader: "starter-h",
        defaultFooter: "starter-f",
      }),
    ]);
  });
});
