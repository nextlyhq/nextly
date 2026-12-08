/**
 * The export's download: the address it asks, the name it saves under, the
 * rows it counts in each format however the file is cut into pieces, a file
 * cut short refused, a refusal read as the API's error, and a stopped export.
 *
 * @module components/features/activity-log/__tests__/export-download.test
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  csvRowCounter,
  exportBody,
  exportFileName,
  jsonRowCounter,
  runActivityLogExport,
} from "../export-download";

const fetches = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock("@admin/lib/api/refreshInterceptor", () => fetches);

afterEach(() => {
  fetches.authFetch.mockReset();
});

/** `text` fed to `counter` in pieces of `size` characters. */
function fed(
  counter: ReturnType<typeof csvRowCounter>,
  text: string,
  size: number
) {
  for (let i = 0; i < text.length; i += size) {
    counter.add(text.slice(i, i + size));
  }
  return counter;
}

const CSV = [
  '\uFEFF"When","Who","Details"\r\n',
  '"2026-12-07T11:20:51+05:00","Ada","{""a"":1}"\r\n',
  // A line break inside a quoted cell is no record.
  '"2026-12-07T11:20:50+05:00","Line one\r\nline two","x"\r\n',
  '"2026-12-07T11:20:49+05:00","Grace",""\r\n',
].join("");

const JSON_FILE = [
  '{"format":"nextly-activity/1","exportedAt":"2026-12-07T11:31:07.000+05:00","filters":{},"owner":false,"rows":[',
  '\n{"id":"activity:1","words":"a\\nb"}',
  ',\n{"id":"activity:2"}',
  ',\n{"id":"security:3"}',
  '\n],"incomplete":false,"complete":true}\n',
].join("");

describe("the row counters", () => {
  it.each([1, 2, 7, 1000])(
    "counts a CSV file's rows, not its header or a quoted line break, in pieces of %i",
    size => {
      const counter = fed(csvRowCounter(), CSV, size);
      expect(counter.rows()).toBe(3);
      expect(counter.finish()).toEqual({ rows: 3, incomplete: false });
    }
  );

  it.each([1, 3, 1000])(
    "counts a JSON file's rows, its head and trailer apart, in pieces of %i",
    size => {
      const counter = fed(jsonRowCounter(), JSON_FILE, size);
      // Its trailer's lines are no rows, while it arrives or after.
      expect(counter.rows()).toBe(3);
      expect(counter.finish()).toEqual({ rows: 3, incomplete: false });
    }
  );

  it("reads whether rows were left out from the trailer alone, never a row's own facts", () => {
    const counter = jsonRowCounter();
    counter.add(
      JSON_FILE.replace(
        '{"id":"security:3"}',
        '{"id":"security:3","facts":{"incomplete":true,"complete":true}}'
      )
    );
    expect(counter.finish()).toEqual({ rows: 3, incomplete: false });
  });

  it("says a JSON file left rows out when its trailer does", () => {
    const counter = jsonRowCounter();
    counter.add(JSON_FILE.replace('"incomplete":false', '"incomplete":true'));
    expect(counter.finish()).toEqual({ rows: 3, incomplete: true });
  });

  it("refuses a JSON file cut short: no complete mark", () => {
    const counter = jsonRowCounter();
    counter.add(JSON_FILE.slice(0, JSON_FILE.indexOf("\n],")));
    expect(() => counter.finish()).toThrow(/ended before it finished/);
  });
});

describe("the address and the file name", () => {
  it("asks the export for the view's own parameters and the format", () => {
    const params = new URLSearchParams({ type: "security", from: "x" });
    params.append("source", "people");
    params.append("source", "keys");
    expect(exportBody(params, "json")).toEqual({
      format: "json",
      filters: { type: "security", from: "x", source: ["people", "keys"] },
    });
  });

  it("saves under the name the server gave, else a plain one", () => {
    expect(
      exportFileName(
        'attachment; filename="activity-log-2026-12-07.csv"',
        "csv"
      )
    ).toBe("activity-log-2026-12-07.csv");
    expect(exportFileName(null, "json")).toBe("activity-log.json");
  });
});

/** A streamed answer of `pieces`, as the export's route sends one. */
function streamed(pieces: string[], init: ResponseInit = {}): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(encoder.encode(piece));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition":
        'attachment; filename="activity-log-2026-12-07.csv"',
    },
    ...init,
  });
}

describe("runActivityLogExport", () => {
  it("reads the whole file, telling progress as it comes, and asks with the session", async () => {
    fetches.authFetch.mockResolvedValue(
      streamed([CSV.slice(0, 40), CSV.slice(40)])
    );
    const progress: number[] = [];
    const file = await runActivityLogExport({
      params: new URLSearchParams({ type: "security" }),
      format: "csv",
      signal: new AbortController().signal,
      onProgress: rows => progress.push(rows),
    });
    expect(file.rows).toBe(3);
    expect(file.fileName).toBe("activity-log-2026-12-07.csv");
    // Read byte for byte: a blob's own text() drops the byte-order mark.
    expect(
      new TextDecoder("utf-8", { ignoreBOM: true }).decode(
        await file.blob.arrayBuffer()
      )
    ).toBe(CSV);
    expect(progress.at(-1)).toBe(3);
    const [url, init] = fetches.authFetch.mock.calls[0] as [
      string,
      RequestInit,
    ];
    // A POST, which the server takes only from the admin's own origin, with
    // the view in its body and nothing in the address.
    expect(url).toMatch(/\/admin\/api\/activity-log\/export$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      format: "csv",
      filters: { type: "security" },
    });
    expect(init.credentials).toBe("include");
  });

  it("throws the API's own error for a refusal, never a file", async () => {
    fetches.authFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "FORBIDDEN",
            message: "Only a signed-in person can export the activity log.",
          },
        }),
        { status: 403, headers: { "content-type": "application/json" } }
      )
    );
    await expect(
      runActivityLogExport({
        params: new URLSearchParams(),
        format: "csv",
        signal: new AbortController().signal,
        onProgress: () => {},
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
      message: "Only a signed-in person can export the activity log.",
    });
  });

  it("refuses a JSON file the server cut short", async () => {
    fetches.authFetch.mockResolvedValue(
      streamed([JSON_FILE.slice(0, JSON_FILE.indexOf("\n],"))])
    );
    await expect(
      runActivityLogExport({
        params: new URLSearchParams(),
        format: "json",
        signal: new AbortController().signal,
        onProgress: () => {},
      })
    ).rejects.toThrow(/ended before it finished/);
  });
});
