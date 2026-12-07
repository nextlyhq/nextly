/**
 * The export's stream, over pages it is handed: it reads a page only when
 * its reader asks for more, writes each format's file whole and only then
 * calls it complete, ends with the error when a page fails, stops when its
 * reader cancels, and never hands anyone but an owner the owners' fields.
 *
 * The rows come from the read, which the integration suite holds to the
 * list; this holds the writing and the pace.
 *
 * @module domains/audit/__tests__/activity-export.test
 */
import { describe, expect, it } from "vitest";

import {
  activityExportStream,
  type ActivityExportOptions,
  type ActivityExportPages,
} from "../activity-export";
import { activityExportFileSchema } from "../activity-export-format";
import type { ActivityLogItem, ActivityLogPage } from "../activity-log-read";

/** A row of the log at `seconds` past a fixed instant, with a sign-in's owner fields. */
function item(n: number): ActivityLogItem {
  return {
    id: `security:row-${n}`,
    record: "security",
    at: new Date(Date.UTC(2026, 10, 20, 12, 0, 0) - n * 1000).toISOString(),
    type: { id: "security", label: "Sign-ins and security" },
    kind: { id: "login-succeeded", label: "Signed in" },
    what: { action: "login-succeeded" },
    actor: {
      kind: "person",
      variant: "named",
      source: "people",
      words: `Person ${n}`,
      person: { id: `u-${n}`, name: `Person ${n}` },
    },
    target: null,
    ipAddress: "203.0.113.7",
    userAgent: "Mozilla/5.0",
  };
}

/**
 * `count` pages of `size` rows, newest first, each but the last naming the
 * next by cursor; `next` counts the pages read after the first, and throws
 * on the page `failOn` names.
 */
function pagesOf(
  count: number,
  size: number,
  options: { failOn?: number; incompleteOn?: number } = {}
): ActivityExportPages & { reads: () => number } {
  const pageAt = (index: number): ActivityLogPage => ({
    items: Array.from({ length: size }, (_, i) => item(index * size + i)),
    hasNext: index < count - 1,
    ...(index < count - 1 ? { nextBefore: `cursor-${index + 1}` } : {}),
    incomplete: index === options.incompleteOn,
  });
  let reads = 0;
  return {
    first: pageAt(0),
    next: before => {
      reads += 1;
      const index = Number(before.slice("cursor-".length));
      if (index === options.failOn) {
        return Promise.reject(new Error("the page could not be read"));
      }
      return Promise.resolve(pageAt(index));
    },
    reads: () => reads,
  };
}

const OPTIONS: ActivityExportOptions = {
  format: "json",
  owner: true,
  filters: { types: ["security"], sources: [], plugin: [] },
  exportedAt: new Date(Date.UTC(2026, 11, 7, 6, 31, 7)),
  timezone: null,
};

/**
 * The whole stream as text, read to its end, a byte-order mark kept (a
 * response's own `text()` takes it out).
 */
async function textOf(stream: ReadableStream<Uint8Array>): Promise<string> {
  const bytes = await new Response(stream).arrayBuffer();
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}

/** Lets every pending task and timer run, so a reader running ahead would have. */
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

describe("activityExportStream's pace", () => {
  it("reads a page only when its reader asks for more, never one ahead", async () => {
    const pages = pagesOf(6, 3);
    const reader = activityExportStream(pages, OPTIONS).getReader();
    // Made, and nothing read past the page already in hand.
    await settle();
    expect(pages.reads()).toBe(0);
    let taken = 0;
    for (;;) {
      const { done } = await reader.read();
      if (done) break;
      taken += 1;
      await settle();
      // Every chunk is one page: the first was in hand, so each later page
      // was read for the chunk just taken, and none beyond it.
      expect(pages.reads()).toBe(taken - 1);
    }
    expect(taken).toBe(6);
    expect(pages.reads()).toBe(5);
  });

  it("stops reading when its reader cancels", async () => {
    const pages = pagesOf(6, 3);
    const reader = activityExportStream(pages, OPTIONS).getReader();
    await reader.read();
    await reader.read();
    await reader.cancel();
    await settle();
    expect(pages.reads()).toBe(1);
  });
});

describe("activityExportStream's JSON", () => {
  it("writes the format first, a row to a line, and complete only after the last", async () => {
    const text = await textOf(activityExportStream(pagesOf(3, 2), OPTIONS));
    // No byte-order mark: the first byte is the object's.
    expect(text.startsWith('{"format":"nextly-activity/1",')).toBe(true);
    const lines = text.trimEnd().split("\n");
    // The head, a line per row, the trailer.
    expect(lines).toHaveLength(1 + 6 + 1);
    expect(lines[lines.length - 1]).toBe(
      '],"incomplete":false,"complete":true}'
    );
    const file = activityExportFileSchema.parse(JSON.parse(text));
    expect(file.rows.map(row => row.id)).toEqual(
      [0, 1, 2, 3, 4, 5].map(n => `security:row-${n}`)
    );
    expect(file.filters).toEqual(OPTIONS.filters);
    expect(file.owner).toBe(true);
  });

  it("writes an empty export as a whole file with no rows", async () => {
    const text = await textOf(activityExportStream(pagesOf(1, 0), OPTIONS));
    const file = activityExportFileSchema.parse(JSON.parse(text));
    expect(file.rows).toEqual([]);
    expect(file.complete).toBe(true);
  });

  it("says the file is incomplete when any page was", async () => {
    const text = await textOf(
      activityExportStream(pagesOf(3, 2, { incompleteOn: 1 }), OPTIONS)
    );
    expect(JSON.parse(text)).toMatchObject({
      incomplete: true,
      complete: true,
    });
  });

  it("gives the times in the site's zone, as the list's answer does", async () => {
    const text = await textOf(
      activityExportStream(pagesOf(1, 1), {
        ...OPTIONS,
        timezone: "Asia/Karachi",
      })
    );
    const file = JSON.parse(text) as {
      exportedAt: string;
      rows: { at: string }[];
    };
    expect(file.exportedAt).toBe("2026-12-07T11:31:07.000+05:00");
    expect(file.rows[0].at).toBe("2026-11-20T17:00:00.000+05:00");
  });

  it("gives anyone but an owner no IP address or browser, even where a page has them", async () => {
    const text = await textOf(
      activityExportStream(pagesOf(2, 2), { ...OPTIONS, owner: false })
    );
    expect(text).not.toContain("203.0.113.7");
    expect(text).not.toContain("Mozilla/5.0");
    const file = activityExportFileSchema.parse(JSON.parse(text));
    expect(file.owner).toBe(false);
    for (const row of file.rows) {
      expect(Object.keys(row)).not.toContain("ipAddress");
      expect(Object.keys(row)).not.toContain("userAgent");
    }
  });
});

describe("activityExportStream's CSV", () => {
  it("writes a byte-order mark, the header, and a record per row", async () => {
    const text = await textOf(
      activityExportStream(pagesOf(2, 2), { ...OPTIONS, format: "csv" })
    );
    expect(text.startsWith('\uFEFF"When","Type"')).toBe(true);
    expect(text.indexOf("\uFEFF", 1)).toBe(-1);
    const records = text.split("\r\n");
    // The header, four records, and nothing after the last line end.
    expect(records).toHaveLength(1 + 4 + 1);
    expect(records[0]).toContain('"IP address","Browser"');
    expect(records[5]).toBe("");
  });

  it("has neither owners' column for anyone else, header included", async () => {
    const text = await textOf(
      activityExportStream(pagesOf(2, 2), {
        ...OPTIONS,
        format: "csv",
        owner: false,
      })
    );
    expect(text).not.toContain("IP address");
    expect(text).not.toContain("Browser");
    expect(text).not.toContain("203.0.113.7");
  });
});

describe("activityExportStream's failures", () => {
  it("ends with the error when a page fails, never calling the file complete", async () => {
    const reader = activityExportStream(
      pagesOf(5, 2, { failOn: 2 }),
      OPTIONS
    ).getReader();
    const decoder = new TextDecoder();
    let text = "";
    let failure: unknown;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("the page could not be read");
    expect(text).toContain("security:row-1");
    expect(text).not.toContain('"complete"');
  });

  it("refuses a page that says more follows but gives no cursor, sending nothing", async () => {
    let asked = 0;
    const pages: ActivityExportPages = {
      first: { items: [item(0)], hasNext: true, incomplete: false },
      // A walk that went on would find a last page and close the file as
      // whole: only the refusal of the cursorless page stops it.
      next: () => {
        asked += 1;
        return Promise.resolve({
          items: [item(1)],
          hasNext: false,
          incomplete: false,
        });
      },
    };
    const reader = activityExportStream(pages, OPTIONS).getReader();
    // The first read fails: not a byte of the file is sent.
    await expect(reader.read()).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
    });
    expect(asked).toBe(0);
  });
});
