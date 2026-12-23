import { describe, expect, it, beforeEach } from "vitest";

import { container } from "../di/container";

import {
  normalizeTimestampsInPayload,
  withTimezoneFormatting,
} from "./date-formatting";

/**
 * Drives a payload through the response pass the way a handler's answer
 * reaches it, with the named site timezone configured (`null` = none), and
 * returns the parsed body a client would read.
 */
async function formatted(
  payload: unknown,
  timezone: string | null
): Promise<unknown> {
  container.registerSingleton("generalSettingsService", () => ({
    getTimezone: async () => timezone,
  }));

  const res = await withTimezoneFormatting(
    new Response(JSON.stringify(payload), {
      headers: { "Content-Type": "application/json" },
      status: 200,
    })
  );
  return res.json();
}

/** The instant a re-rendered string names, for instant-preserved checks. */
function instantOf(value: unknown): number {
  return new Date(value as string).getTime();
}

// This suite exercises the API-side timestamp contract that nextly owns.
// The admin panel has its own formatter tests in the admin package; nextly
// must not import admin source, so the assertions here verify nextly's real
// behavior with timezone-independent epoch/string checks rather than a
// display formatter.
//
// The contract (see `normalizeTimestampsInPayload`): a naive wall-clock
// string is read as UTC, and the value is re-rendered carrying the target
// timezone's offset. The instant it denotes never changes — only the offset
// suffix does — so a client knows which offset to display without the stored
// moment being shifted.

describe("date formatting (API normalization contract)", () => {
  beforeEach(() => {
    container.clear();
  });

  it("re-renders a naive timestamp with the timezone's offset without moving the instant", () => {
    const payload = {
      createdAt: "2026-04-03T12:34:56",
      nested: { updatedAt: "2026-04-03 18:00:00" },
    };
    const normalized = normalizeTimestampsInPayload(
      payload,
      "America/New_York"
    ) as { createdAt: string; nested: { updatedAt: string } };

    // Carries an explicit offset (or Z), so it is an unambiguous instant.
    expect(normalized.createdAt).toMatch(/[+-]\d{2}:\d{2}|Z$/);
    expect(normalized.nested.updatedAt).toMatch(/[+-]\d{2}:\d{2}|Z$/);

    // The instant equals the source read as UTC (naive input is treated as
    // UTC; only the rendered offset changes).
    expect(new Date(normalized.createdAt).getTime()).toBe(
      Date.parse("2026-04-03T12:34:56Z")
    );
    expect(new Date(normalized.nested.updatedAt).getTime()).toBe(
      Date.parse("2026-04-03T18:00:00Z")
    );

    // And it renders with New York's offset in early April (EDT, -04:00).
    expect(normalized.createdAt).toContain("-04:00");
  });

  it("changes the rendered offset per timezone while preserving the instant", () => {
    const value = { createdAt: "2026-04-03T12:34:56" };

    const inNewYork = normalizeTimestampsInPayload(
      value,
      "America/New_York"
    ) as { createdAt: string };
    const inTokyo = normalizeTimestampsInPayload(value, "Asia/Tokyo") as {
      createdAt: string;
    };

    // Same moment in time, different offset labels.
    expect(new Date(inNewYork.createdAt).getTime()).toBe(
      new Date(inTokyo.createdAt).getTime()
    );
    expect(inNewYork.createdAt).not.toBe(inTokyo.createdAt);
    expect(inNewYork.createdAt).toContain("-04:00");
    expect(inTokyo.createdAt).toContain("+09:00");
  });

  it("transforms nested timestamps on a Response using the configured timezone", async () => {
    let activeTimezone = "America/New_York";
    container.registerSingleton("generalSettingsService", () => ({
      getTimezone: async () => activeTimezone,
    }));

    const originalPayload = {
      data: { data: { createdAt: "2026-04-03T12:34:56" } },
    };

    const transformed = await withTimezoneFormatting(
      new Response(JSON.stringify(originalPayload), {
        headers: { "Content-Type": "application/json" },
        status: 200,
      })
    );
    const json = (await transformed.json()) as {
      data: { data: { createdAt: string } };
    };

    expect(json.data.data.createdAt).toMatch(/[+-]\d{2}:\d{2}|Z$/);
    expect(json.data.data.createdAt).toContain("-04:00");

    // Switching the configured timezone re-renders the same instant with a
    // different offset.
    activeTimezone = "Asia/Tokyo";
    const transformedAgain = await withTimezoneFormatting(
      new Response(JSON.stringify(originalPayload), {
        headers: { "Content-Type": "application/json" },
        status: 200,
      })
    );
    const jsonAgain = (await transformedAgain.json()) as {
      data: { data: { createdAt: string } };
    };

    expect(new Date(jsonAgain.data.data.createdAt).getTime()).toBe(
      new Date(json.data.data.createdAt).getTime()
    );
    expect(jsonAgain.data.data.createdAt).not.toBe(json.data.data.createdAt);
    expect(jsonAgain.data.data.createdAt).toContain("+09:00");
  });

  it("keeps unset-timezone payloads in UTC", async () => {
    container.registerSingleton("generalSettingsService", () => ({
      getTimezone: async () => null,
    }));

    const payload = { data: { updatedAt: "2026-04-03T12:34:56" } };

    const transformed = await withTimezoneFormatting(
      new Response(JSON.stringify(payload), {
        headers: { "Content-Type": "application/json" },
        status: 200,
      })
    );
    const json = (await transformed.json()) as { data: { updatedAt: string } };

    expect(json.data.updatedAt).toBe("2026-04-03T12:34:56.000Z");
  });
});

// The key pattern is the system's own declaration of what a timestamp field
// is. A value under a key it recognises re-renders in the site timezone
// (covered by the contract cases above); a value under any other key is text
// the system has said nothing about, and comes back exactly as it was stored,
// however date-like it looks. The cases below pin that rule at every position
// a value can sit in — and the recognised-key rule inside arrays, where the
// enclosing key decides for members that have no key of their own.

describe("a recognised key's non-timestamp scalar comes back as stored", () => {
  beforeEach(() => {
    container.clear();
  });

  it.each(["America/New_York", null])(
    "keeps null, a number, a boolean and date-looking text under date-like keys (timezone: %s)",
    async timezone => {
      const payload = {
        date: null,
        createdAt: "Summer 2026",
        updatedAt: 42,
        publishedAt: true,
      };

      expect(await formatted(payload, timezone)).toEqual(payload);
    }
  );
});

describe("an object or array is walked at every depth, member by member", () => {
  beforeEach(() => {
    container.clear();
  });

  const iso = "2026-04-03T12:34:56";

  it.each(["America/New_York", null])(
    "judges each member of an object under a recognised key by its own key (timezone: %s)",
    async timezone => {
      const json = (await formatted(
        { date: { createdAt: iso, label: iso } },
        timezone
      )) as { date: { createdAt: string; label: string } };

      expect(instantOf(json.date.createdAt)).toBe(Date.parse(`${iso}Z`));
      expect(json.date.createdAt).toContain(timezone === null ? "Z" : "-04:00");
      expect(json.date.label).toBe(iso);
    }
  );

  it.each(["America/New_York", null])(
    "judges each member of an object under an unrecognised key by its own key (timezone: %s)",
    async timezone => {
      const json = (await formatted(
        { metadata: { createdAt: iso, label: iso } },
        timezone
      )) as { metadata: { createdAt: string; label: string } };

      expect(instantOf(json.metadata.createdAt)).toBe(Date.parse(`${iso}Z`));
      expect(json.metadata.createdAt).toContain(
        timezone === null ? "Z" : "-04:00"
      );
      expect(json.metadata.label).toBe(iso);
    }
  );

  it("walks records nested in arrays at depth by the same rules", async () => {
    const json = (await formatted(
      { data: { items: [{ metadata: { createdAt: iso, label: iso } }] } },
      "America/New_York"
    )) as {
      data: { items: { metadata: { createdAt: string; label: string } }[] };
    };

    expect(instantOf(json.data.items[0].metadata.createdAt)).toBe(
      Date.parse(`${iso}Z`)
    );
    expect(json.data.items[0].metadata.label).toBe(iso);
  });
});

describe("a scalar under an unrecognised key comes back as stored", () => {
  beforeEach(() => {
    container.clear();
  });

  const iso = "2026-04-03T12:34:56";
  const mysql = "2026-04-03 18:00:00";

  it.each(["America/New_York", null])(
    "at the top level, however date-like it looks (timezone: %s)",
    async timezone => {
      const json = (await formatted(
        { version: iso, token: mysql },
        timezone
      )) as { version: string; token: string };

      expect(json.version).toBe(iso);
      expect(json.token).toBe(mysql);
    }
  );

  it.each(["America/New_York", null])(
    "nested in objects (timezone: %s)",
    async timezone => {
      const json = (await formatted(
        { metadata: { version: iso, token: mysql } },
        timezone
      )) as { metadata: { version: string; token: string } };

      expect(json.metadata.version).toBe(iso);
      expect(json.metadata.token).toBe(mysql);
    }
  );

  it.each(["America/New_York", null])(
    "inside arrays (timezone: %s)",
    async timezone => {
      const json = (await formatted({ tags: [iso, mysql] }, timezone)) as {
        tags: string[];
      };

      expect(json.tags).toEqual([iso, mysql]);
    }
  );

  it.each(["America/New_York", null])(
    "as a bare payload with no key at all (timezone: %s)",
    async timezone => {
      expect(await formatted(iso, timezone)).toBe(iso);
      expect(await formatted(mysql, timezone)).toBe(mysql);
    }
  );

  it.each(["America/New_York", null])(
    "as a bare string in a top-level array (timezone: %s)",
    async timezone => {
      expect(await formatted([iso, mysql], timezone)).toEqual([iso, mysql]);
    }
  );
});

// The camelCase arm of the declaration: a key ending in "At" names an instant
// wherever no separator does, so the system's own `uploadedAt`/`exportedAt`
// fields re-render like the listed words do.
describe("a camelCase key ending in At is recognised", () => {
  beforeEach(() => {
    container.clear();
  });

  const iso = "2026-04-03T12:34:56";

  it.each(["America/New_York", null])(
    "re-renders values under camelCase At keys (timezone: %s)",
    async timezone => {
      const json = (await formatted(
        { uploadedAt: iso, exportedAt: iso },
        timezone
      )) as { uploadedAt: string; exportedAt: string };

      expect(instantOf(json.uploadedAt)).toBe(Date.parse(`${iso}Z`));
      expect(instantOf(json.exportedAt)).toBe(Date.parse(`${iso}Z`));
      expect(json.uploadedAt).toContain(timezone === null ? "Z" : "-04:00");
      expect(json.exportedAt).toContain(timezone === null ? "Z" : "-04:00");
    }
  );

  it.each(["America/New_York", null])(
    "keeps a word that merely ends in at (timezone: %s)",
    async timezone => {
      const json = (await formatted({ format: iso, cat: iso }, timezone)) as {
        format: string;
        cat: string;
      };

      expect(json.format).toBe(iso);
      expect(json.cat).toBe(iso);
    }
  );
});

describe("values under a recognised key inside an array", () => {
  beforeEach(() => {
    container.clear();
  });

  const iso = "2026-04-03T12:34:56";
  const mysql = "2026-04-03 18:00:00";

  it("re-renders each record's timestamp keys while its other values are kept", async () => {
    const json = (await formatted(
      { items: [{ createdAt: iso, label: iso }] },
      "America/New_York"
    )) as { items: { createdAt: string; label: string }[] };

    expect(instantOf(json.items[0].createdAt)).toBe(Date.parse(`${iso}Z`));
    expect(json.items[0].createdAt).toContain("-04:00");
    expect(json.items[0].label).toBe(iso);
  });

  it("re-renders bare timestamp strings under a recognised key, and not under an unrecognised one", async () => {
    const values = [iso, mysql];

    const dated = (await formatted({ date: values }, "America/New_York")) as {
      date: string[];
    };
    expect(instantOf(dated.date[0])).toBe(Date.parse(`${iso}Z`));
    expect(instantOf(dated.date[1])).toBe(Date.parse("2026-04-03T18:00:00Z"));
    expect(dated.date[0]).toContain("-04:00");

    // A fresh registration: the singleton from the call above is cached in
    // the container until it is cleared.
    container.clear();
    const canonical = (await formatted({ date: values }, null)) as {
      date: string[];
    };
    expect(canonical.date).toEqual([
      "2026-04-03T12:34:56.000Z",
      "2026-04-03T18:00:00.000Z",
    ]);

    const kept = (await formatted({ labels: values }, "America/New_York")) as {
      labels: string[];
    };
    expect(kept.labels).toEqual(values);
  });
});
