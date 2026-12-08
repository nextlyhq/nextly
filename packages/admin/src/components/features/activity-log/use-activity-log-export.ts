/**
 * The Export dialog's behaviour, apart from how it is drawn: running an
 * export, its progress said at most once a second, stopping it, its failure,
 * and the confirmation once the file is saved.
 *
 * @module components/features/activity-log/use-activity-log-export
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { toast } from "@admin/components/ui";
import { isApiError } from "@admin/lib/api/parseApiError";

import {
  runActivityLogExport,
  saveExportedFile,
  type ExportFormat,
} from "./export-download";

/** Where an export stands. */
export type ExportPhase =
  | { kind: "choosing" }
  | { kind: "exporting"; rows: number }
  | { kind: "failed"; message: string }
  | { kind: "stopped" };

/** How often the progress line may change, so a screen reader is not flooded. */
const PROGRESS_EVERY_MS = 1000;
/** How long "Export stopped" stays before the dialog closes. */
const STOPPED_FOR_MS = 1500;

/** A count of rows in words: "1 row", "1,204 rows". */
export function rowsWords(rows: number): string {
  return `${new Intl.NumberFormat("en-US").format(rows)} ${rows === 1 ? "row" : "rows"}`;
}

/** What a failed export says. */
const CUT_SHORT =
  "The export stopped before it finished, so no file was saved; the export is still recorded in the log. Try again, or narrow the dates.";

/** What an export that failed says: the API's refusal, or that it was cut short. */
function failureWords(error: unknown): string {
  if (isApiError(error) && error.message) {
    return `The export couldn’t start: ${error.message}`;
  }
  return CUT_SHORT;
}

/** What a saved export's confirmation says. */
function confirm(
  file: { rows: number; fileName: string; incomplete: boolean },
  format: ExportFormat
): void {
  const missing = file.incomplete
    ? " Some rows may be missing, because a permission check couldn’t be answered."
    : "";
  toast.success(`Exported ${rowsWords(file.rows)} as ${format.toUpperCase()}`, {
    description: `${file.fileName} · The export is recorded in the log.${missing}`,
  });
}

/** The export dialog's state and what it can do. */
export interface ActivityLogExport {
  phase: ExportPhase;
  start: (format: ExportFormat) => void;
  /** Stops an export running; nothing is saved. */
  stop: () => void;
  /** Back to choosing, from a failure. */
  reset: () => void;
}

/**
 * Runs exports of the view `readParams` measures when one starts. `onSaved`
 * runs once a file is saved; `onClose` once a stopped export has said so.
 * `onRecorded` runs once an export ends any way, saved, stopped or failed:
 * the export's record is written before its first byte, so the page reads its
 * list again to show it.
 */
export function useActivityLogExport({
  readParams,
  onSaved,
  onClose,
  onRecorded,
}: {
  readParams: () => URLSearchParams;
  onSaved: () => void;
  onClose: () => void;
  onRecorded: () => void;
}): ActivityLogExport {
  const [phase, setPhase] = useState<ExportPhase>({ kind: "choosing" });
  const running = useRef<AbortController | null>(null);
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null);

  // An export still running when the page goes is stopped with it.
  useEffect(
    () => () => {
      running.current?.abort();
      if (closing.current) clearTimeout(closing.current);
    },
    []
  );

  const start = useCallback(
    (format: ExportFormat) => {
      if (running.current) return;
      const controller = new AbortController();
      running.current = controller;
      setPhase({ kind: "exporting", rows: 0 });
      let said = 0;
      void runActivityLogExport({
        params: readParams(),
        format,
        signal: controller.signal,
        onProgress: rows => {
          const now = Date.now();
          if (now - said < PROGRESS_EVERY_MS) return;
          said = now;
          setPhase({ kind: "exporting", rows });
        },
      })
        .then(file => {
          saveExportedFile(file.blob, file.fileName);
          confirm(file, format);
          setPhase({ kind: "choosing" });
          onSaved();
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) {
            setPhase({ kind: "stopped" });
            closing.current = setTimeout(() => {
              setPhase({ kind: "choosing" });
              onClose();
            }, STOPPED_FOR_MS);
            return;
          }
          setPhase({ kind: "failed", message: failureWords(error) });
        })
        .finally(() => {
          running.current = null;
          onRecorded();
        });
    },
    [readParams, onSaved, onClose, onRecorded]
  );

  return {
    phase,
    start,
    stop: () => running.current?.abort(),
    reset: () => setPhase({ kind: "choosing" }),
  };
}
