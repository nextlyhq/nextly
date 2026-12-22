/**
 * A site that names no set starting with its own header and footer: the
 * starter made once, the parts the site chose kept, and nothing half-made
 * left by a run that fails or loses the claim.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./starter-seed", () => ({
  createStarterComponents: vi.fn(async () => ({
    header: { id: "mine-h", fingerprint: "h1" },
    footer: { id: "mine-f", fingerprint: "f1" },
  })),
  removeStarterComponents: vi.fn(async () => undefined),
}));
vi.mock("./store", () => ({
  readLayoutSettings: vi.fn(async () => ({ parts: {}, rev: "1" })),
  writeLayoutSettings: vi.fn(async () => undefined),
}));

import type { CarryOverParts } from "./carry-over";
import type { EnsureDefaultDeps } from "./ensure-default";
import { startWithOwnParts } from "./fresh-start";
import type { StarterRecord, StarterRecordStore } from "./starter-record";
import {
  createStarterComponents,
  removeStarterComponents,
} from "./starter-seed";
import { readLayoutSettings, writeLayoutSettings } from "./store";

const THEIRS: StarterRecord = {
  set: null,
  header: { id: "theirs-h", fingerprint: "h2" },
  footer: { id: "theirs-f", fingerprint: "f2" },
};

function record(
  recorded: StarterRecord | "made" | null,
  claims = true
): StarterRecordStore & { claim: ReturnType<typeof vi.fn> } {
  let current = recorded;
  return {
    read: vi.fn(async () => current),
    readClaim: vi.fn(async () => null),
    claim: vi.fn(async (made: StarterRecord) => {
      if (!claims) {
        current = THEIRS;
        return false;
      }
      current = made;
      return true;
    }),
    release: vi.fn(async () => undefined),
  };
}

function deps(starter: StarterRecordStore | undefined) {
  const mark = {
    read: vi.fn(async () => null),
    readOn: vi.fn(async () => null),
    write: vi.fn(async () => undefined),
  };
  const carryOver: CarryOverParts = {
    mark,
    retirement: { carried: false },
    components: "components",
    info: vi.fn(),
    problem: {
      record: vi.fn(async () => undefined),
      clear: vi.fn(async () => undefined),
    },
  };
  const run: EnsureDefaultDeps & { carryOver: CarryOverParts } = {
    nextly: {} as EnsureDefaultDeps["nextly"],
    slugs: { layouts: "layouts", settings: "settings" },
    pagesSlug: "pages",
    removals: {} as EnsureDefaultDeps["removals"],
    warn: vi.fn(),
    now: () => new Date("2026-12-23T00:00:00Z"),
    carryOver,
    ...(starter === undefined
      ? {}
      : {
          starter: {
            components: "components",
            record: starter,
            removeComponent: vi.fn(),
          },
        }),
  };
  return { run, mark, carryOver };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("startWithOwnParts", () => {
  it("makes the starter, recorded in no set, the site's default header and footer, then records the carry-over done", async () => {
    const store = record(null);
    const { run, mark, carryOver } = deps(store);
    await startWithOwnParts(run);
    expect(store.claim).toHaveBeenCalledWith(
      expect.objectContaining({ set: null })
    );
    expect(writeLayoutSettings).toHaveBeenCalledWith(
      run.nextly,
      run.slugs,
      expect.anything(),
      {
        defaultHeader: "mine-h",
        noDefaultHeader: false,
        defaultFooter: "mine-f",
        noDefaultFooter: false,
      }
    );
    expect(mark.write).toHaveBeenCalledWith("carried:2026-12-23T00:00:00.000Z");
    expect(carryOver.retirement.carried).toBe(true);
  });

  it("keeps a part the site chose itself", async () => {
    vi.mocked(readLayoutSettings).mockResolvedValueOnce({
      defaultLayout: null,
      seededLayout: null,
      defaultLayoutChangedBy: null,
      parts: { defaultHeader: "chosen" },
      rev: "1",
    });
    const { run } = deps(record(null));
    await startWithOwnParts(run);
    expect(writeLayoutSettings).toHaveBeenCalledWith(
      run.nextly,
      run.slugs,
      expect.anything(),
      { defaultFooter: "mine-f", noDefaultFooter: false }
    );
  });

  it("removes what it made and uses the other run's starter when that run claimed first", async () => {
    const { run, mark } = deps(record(null, false));
    await startWithOwnParts(run);
    expect(removeStarterComponents).toHaveBeenCalledWith(expect.anything(), [
      "mine-h",
      "mine-f",
    ]);
    expect(writeLayoutSettings).toHaveBeenCalledWith(
      run.nextly,
      run.slugs,
      expect.anything(),
      expect.objectContaining({
        defaultHeader: "theirs-h",
        defaultFooter: "theirs-f",
      })
    );
    expect(mark.write).toHaveBeenCalledTimes(1);
  });

  it("makes no starter where one was ever recorded, and writes the recorded one's defaults", async () => {
    const { run } = deps(record(THEIRS));
    await startWithOwnParts(run);
    expect(createStarterComponents).not.toHaveBeenCalled();
    expect(writeLayoutSettings).toHaveBeenCalledWith(
      run.nextly,
      run.slugs,
      expect.anything(),
      expect.objectContaining({ defaultHeader: "theirs-h" })
    );
  });

  it("keeps its claimed starter and records nothing done when the defaults cannot be written, so the next pass finishes", async () => {
    vi.mocked(writeLayoutSettings).mockRejectedValueOnce(new Error("locked"));
    const store = record(null);
    const { run, mark } = deps(store);
    await expect(startWithOwnParts(run)).rejects.toThrow("locked");
    // Claimed, it may already be another run's defaults: never removed.
    expect(store.release).not.toHaveBeenCalled();
    expect(removeStarterComponents).not.toHaveBeenCalled();
    expect(mark.write).not.toHaveBeenCalled();

    const next = deps(store);
    await startWithOwnParts(next.run);
    expect(createStarterComponents).toHaveBeenCalledTimes(1);
    expect(writeLayoutSettings).toHaveBeenLastCalledWith(
      next.run.nextly,
      next.run.slugs,
      expect.anything(),
      expect.objectContaining({ defaultHeader: "mine-h" })
    );
    expect(next.mark.write).toHaveBeenCalledTimes(1);
  });

  it("removes what it made when its claim fails", async () => {
    const store = record(null);
    store.claim.mockRejectedValueOnce(new Error("options table locked"));
    const { run, mark } = deps(store);
    await expect(startWithOwnParts(run)).rejects.toThrow(
      "options table locked"
    );
    expect(removeStarterComponents).toHaveBeenCalledWith(expect.anything(), [
      "mine-h",
      "mine-f",
    ]);
    expect(mark.write).not.toHaveBeenCalled();
  });

  it("records the carry-over done, with no starter, on a site that draws its own header and footer", async () => {
    const { run, mark } = deps(undefined);
    await startWithOwnParts(run);
    expect(createStarterComponents).not.toHaveBeenCalled();
    expect(writeLayoutSettings).not.toHaveBeenCalled();
    expect(mark.write).toHaveBeenCalledTimes(1);
  });
});
