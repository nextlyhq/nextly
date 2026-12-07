/**
 * Exporting the Activity log from the page: asking the export for the view's
 * own read parameters, reading its streamed file into memory while counting
 * its rows, and saving it.
 *
 * Read with `fetch` rather than followed as a link, so a refusal comes back
 * as the API's error rather than a downloaded error file, the export can be
 * stopped, and the page can say how many rows it held. The server's own
 * record of the export is the authority; the count here is what the file
 * holds.
 *
 * @module components/features/activity-log/export-download
 */

import { BASE_URL } from "@admin/lib/api/fetcher";
import { parseApiError } from "@admin/lib/api/parseApiError";
import { authFetch } from "@admin/lib/api/refreshInterceptor";

/** The two formats the export writes. */
export type ExportFormat = "csv" | "json";

/** A finished export: the file, its name and how many rows it holds. */
export interface ExportedFile {
  blob: Blob;
  fileName: string;
  rows: number;
  /** Whether the server said some rows were left out (JSON only). */
  incomplete: boolean;
}

/** The export's address for the view's read parameters and a format. */
export function exportUrl(
  params: URLSearchParams,
  format: ExportFormat
): string {
  const query = new URLSearchParams(params);
  query.set("format", format);
  return `${BASE_URL}/activity-log/export?${query.toString()}`;
}

/**
 * The file name the server gave in `Content-Disposition`, or a plain one in
 * the format's extension where it gave none.
 */
export function exportFileName(
  disposition: string | null,
  format: ExportFormat
): string {
  const named = disposition?.match(/filename="([^"]+)"/)?.[1];
  return named ?? `activity-log.${format}`;
}

/** Counts a file's rows as its text arrives, a piece at a time. */
export interface RowCounter {
  add(text: string): void;
  /** The rows taken so far. */
  rows(): number;
  /**
   * The rows the whole file holds, once it has ended, and whether the
   * server said some were left out. Throws when the file was cut short.
   */
  finish(): { rows: number; incomplete: boolean };
}

/**
 * A CSV file's records, counted outside quotes, so a line break inside a
 * quoted cell is no record. The first record is the header.
 */
export function csvRowCounter(): RowCounter {
  let inQuotes = false;
  let records = 0;
  return {
    add(text) {
      for (const char of text) {
        if (char === '"') inQuotes = !inQuotes;
        else if (char === "\n" && !inQuotes) records += 1;
      }
    },
    rows: () => Math.max(0, records - 1),
    finish: () => ({ rows: Math.max(0, records - 1), incomplete: false }),
  };
}

/** How much of the file's end is kept, to read its trailer. */
const TAIL_LENGTH = 256;

/**
 * A `nextly-activity/1` file's rows: one to a line, each after a line break,
 * so the line breaks are the rows until the trailer's two. A line break
 * inside a value is always escaped in JSON, so every one is a separator. The
 * trailer says whether the file is whole (`complete`) and whether rows were
 * left out (`incomplete`).
 */
export function jsonRowCounter(): RowCounter {
  let breaks = 0;
  let tail = "";
  return {
    add(text) {
      for (const char of text) if (char === "\n") breaks += 1;
      tail = (tail + text).slice(-TAIL_LENGTH);
    },
    rows: () => breaks,
    finish() {
      if (!/"complete":true\}\s*$/.test(tail)) {
        throw new Error("The export ended before it finished.");
      }
      return {
        rows: Math.max(0, breaks - 2),
        incomplete: tail.includes('"incomplete":true'),
      };
    },
  };
}

/**
 * Runs an export of the view `params` describes: refused exports throw the
 * API's error, a file cut short throws, and `signal` stops it. `onProgress`
 * is told the rows taken so far as the file arrives.
 */
export async function runActivityLogExport(options: {
  params: URLSearchParams;
  format: ExportFormat;
  signal: AbortSignal;
  onProgress: (rows: number) => void;
}): Promise<ExportedFile> {
  const { format, signal, onProgress } = options;
  const res = await authFetch(exportUrl(options.params, format), {
    method: "GET",
    credentials: "include",
    signal,
  });
  if (!res.ok || !res.body) {
    const json: unknown = await res.json().catch(() => null);
    throw parseApiError(json, res.status);
  }
  const counter = format === "csv" ? csvRowCounter() : jsonRowCounter();
  const parts: Uint8Array[] = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    counter.add(decoder.decode(value, { stream: true }));
    onProgress(counter.rows());
  }
  counter.add(decoder.decode());
  const { rows, incomplete } = counter.finish();
  return {
    blob: new Blob(parts as BlobPart[], {
      type: res.headers.get("content-type") ?? "application/octet-stream",
    }),
    fileName: exportFileName(res.headers.get("content-disposition"), format),
    rows,
    incomplete,
  };
}

/** Saves `blob` as `fileName`, through an object address the page lets go of after. */
export function saveExportedFile(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  // Let go once the click has been handled: the browser has the file by then.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
