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

/** The export's address. */
const EXPORT_URL: string = `${BASE_URL}/activity-log/export`;

/**
 * What an export asks for, as its POST's body: the format, and the view's
 * read parameters by name, a repeated one as a list.
 */
export function exportBody(
  params: URLSearchParams,
  format: ExportFormat
): { format: ExportFormat; filters: Record<string, string | string[]> } {
  const filters: Record<string, string | string[]> = {};
  for (const name of new Set(params.keys())) {
    const values = params.getAll(name);
    filters[name] = values.length === 1 ? values[0] : values;
  }
  return { format, filters };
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

/** The trailer that closes a whole file, read as its own last object. */
const TRAILER = /\n\],"incomplete":(true|false),"complete":true\}\s*$/;

/**
 * A `nextly-activity/1` file's rows: one to a line, each starting a line
 * with `{`. A line break inside a value is always escaped in JSON, so only
 * a row starts a line that way; the trailer's lines start with `]`. The
 * trailer alone says whether the file is whole (`complete`) and whether rows
 * were left out (`incomplete`): read as the file's last object, never found
 * anywhere in its end, where a row's own facts could hold the same words.
 */
export function jsonRowCounter(): RowCounter {
  let rows = 0;
  let previous = "";
  let tail = "";
  return {
    add(text) {
      for (const char of text) {
        if (previous === "\n" && char === "{") rows += 1;
        previous = char;
      }
      tail = (tail + text).slice(-TAIL_LENGTH);
    },
    rows: () => rows,
    finish() {
      const trailer = TRAILER.exec(tail);
      if (trailer === null) {
        throw new Error("The export ended before it finished.");
      }
      return { rows, incomplete: trailer[1] === "true" };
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
  // A POST: it records the export, so the server takes it only from the
  // admin's own origin.
  const res = await authFetch(EXPORT_URL, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(exportBody(options.params, format)),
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
