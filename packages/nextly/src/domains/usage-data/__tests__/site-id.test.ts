/**
 * The site ID: made once, kept, random, and settled by the database when two
 * instances make it at once.
 *
 * The separating property for "never derived" is DISTINCTNESS between two
 * sites that share everything an ID could be derived from: the same address,
 * the same database address and the same content. A hash of any of those has
 * the right shape and gives both sites one ID; only a random one differs.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { USAGE_META_KEYS } from "../keys";
import { ensureSiteId } from "../site-id";
import { fakeMeta } from "./fake-meta";

const HEX_128 = /^[0-9a-f]{32}$/;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("ensureSiteId", () => {
  it("makes a random 128-bit ID on the first call and keeps it on the next", async () => {
    const meta = fakeMeta();
    const first = await ensureSiteId(meta);
    expect(first).toMatch(HEX_128);
    expect(JSON.parse(meta.rows.get(USAGE_META_KEYS.siteId) ?? "null")).toBe(
      first
    );

    const second = await ensureSiteId(meta);
    expect(second).toBe(first);
    // Read and kept: the second call writes nothing.
    expect(meta.insertIfAbsent).toHaveBeenCalledTimes(1);
  });

  it("gives two sites with the same address, database address and content different IDs", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.com");
    vi.stubEnv("DATABASE_URL", "postgres://db.example.com/site");
    const content = {
      "seed.completedAt": "2026-01-01T00:00:00.000Z",
      "site.firstStartedAt": "2026-01-01T00:00:00.000Z",
    };
    const a = await ensureSiteId(fakeMeta(content));
    const b = await ensureSiteId(fakeMeta(content));
    expect(a).toMatch(HEX_128);
    expect(b).toMatch(HEX_128);
    expect(a).not.toBe(b);
  });

  it("keeps an ID already stored, even one it would not make, and writes nothing", async () => {
    const meta = fakeMeta({ [USAGE_META_KEYS.siteId]: "copied-from-another" });
    expect(await ensureSiteId(meta)).toBe("copied-from-another");
    expect(meta.insertIfAbsent).not.toHaveBeenCalled();
    expect(meta.rows.get(USAGE_META_KEYS.siteId)).toBe(
      JSON.stringify("copied-from-another")
    );
  });

  it("answers the ID that landed first when another instance makes one at the same moment", async () => {
    const meta = fakeMeta();
    // The other instance's insert lands between this one's read and its own
    // insert, which the conditional insert then leaves alone.
    meta.insertIfAbsent.mockImplementationOnce(async (key: string) => {
      meta.rows.set(key, JSON.stringify("f".repeat(32)));
    });
    expect(await ensureSiteId(meta)).toBe("f".repeat(32));
  });

  it("uses the maker it is given, and only when no ID is stored", async () => {
    const makeId = vi.fn(() => "a".repeat(32));
    const meta = fakeMeta();
    expect(await ensureSiteId(meta, makeId)).toBe("a".repeat(32));
    expect(await ensureSiteId(meta, makeId)).toBe("a".repeat(32));
    expect(makeId).toHaveBeenCalledTimes(1);
  });
});
