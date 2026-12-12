"use client";

/**
 * Export this view: the Activity log's filtered view as a CSV or JSON file.
 * The dialog says what the file holds and that the export is recorded; while
 * it runs it says how many rows have come, and Cancel stops it; a failure
 * says nothing was saved, with Try again. A saved export closes the dialog,
 * and a message names its rows and file.
 *
 * @module components/features/activity-log/ExportDialog
 */

import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
  RadioGroup,
  RadioGroupItem,
} from "@nextlyhq/ui";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type RefObject,
} from "react";

import {
  AlertTriangle,
  Download,
  Loader2,
  RotateCcw,
} from "@admin/components/icons";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";

import { filterSummary } from "./activity-log-address";
import type { ActivityLogView } from "./ActivityLogScreen";
import type { ExportFormat } from "./export-download";
import {
  rowsWords,
  useActivityLogExport,
  type ExportPhase,
} from "./use-activity-log-export";

/** The formats, as the dialog offers them. */
const FORMATS: readonly { id: ExportFormat; label: string; hint: string }[] = [
  { id: "csv", label: "CSV", hint: "Opens in a spreadsheet." },
  {
    id: "json",
    label: "JSON",
    hint: "For tools and scripts. The same row format as the API.",
  },
];

/** What the file holds, said as the export's own note does. */
function ownerNote(owner: boolean): string {
  return owner
    ? "It includes IP addresses and browsers, because you’re an owner."
    : "It has no IP addresses or browsers. Only owners’ exports include them.";
}

/** The view's filters in words, or that there are none. */
function viewSummary(view: ActivityLogView): string {
  return view.filtered
    ? filterSummary(view.filters, view.names)
    : "No filters: everything you can see";
}

/** What a CSV can't say, which the JSON file can. */
const CSV_NOTE =
  "CSV can’t show if rows were left out or the file was cut short. Use JSON for a file you can verify.";

/**
 * The line under the format choice while an export runs or after it stops.
 * Focusable, so focus has somewhere to go when both buttons are unavailable.
 */
function PhaseLine({
  phase,
  lineRef,
}: {
  phase: ExportPhase;
  lineRef: RefObject<HTMLParagraphElement | null>;
}): JSX.Element {
  // Always in the page, so a screen reader hears each change of a region it
  // knows; drawn only while it says something, so it adds no gap when empty.
  const text =
    phase.kind === "exporting"
      ? `${rowsWords(phase.rows)} so far`
      : phase.kind === "stopped"
        ? "Export stopped. No file was saved; the export is still recorded in the log."
        : "";
  return (
    <p
      ref={lineRef}
      role="status"
      tabIndex={-1}
      className="text-sm text-muted-foreground empty:sr-only focus:outline-none"
    >
      {text}
    </p>
  );
}

/** A failed export: what happened, and Try again. */
function Failed({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}): JSX.Element {
  return (
    <Alert variant="destructive">
      <AlertTriangle className="size-4" aria-hidden />
      <AlertDescription>
        <p>{message}</p>
        <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
          <RotateCcw className="size-4" aria-hidden />
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

interface ExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  view: ActivityLogView;
  /** Where focus goes once the dialog closes: the button that opened it. */
  returnFocus?: RefObject<HTMLButtonElement | null>;
}

/** The Export dialog for the view as it stands. */
function ExportDialog({
  open,
  onOpenChange,
  view,
  returnFocus,
}: ExportDialogProps): JSX.Element {
  const [format, setFormat] = useState<ExportFormat>("csv");
  const { isSuperAdmin } = useCurrentUserPermissions();
  const title = useRef<HTMLHeadingElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const line = useRef<HTMLParagraphElement>(null);
  const legend = useId();
  const exported = useActivityLogExport({
    readParams: view.readParams,
    onSaved: () => onOpenChange(false),
    onClose: () => onOpenChange(false),
    onRecorded: view.refresh,
  });
  const { phase } = exported;
  const busy = phase.kind === "exporting";
  // Both buttons are unavailable once it has stopped: focus goes to the line
  // that says so, rather than staying on a button that can't be used.
  useEffect(() => {
    if (phase.kind === "stopped") line.current?.focus();
  }, [phase.kind]);
  // The button that starts an export is unavailable while it runs, so focus
  // moves to Cancel, which stops it.
  const begin = () => {
    cancel.current?.focus();
    exported.start(format);
  };
  const close = (next: boolean) => {
    if (next) return onOpenChange(true);
    // Closing while it runs stops it, and the dialog says so before it goes.
    if (busy) return exported.stop();
    if (phase.kind === "stopped") return;
    exported.reset();
    onOpenChange(false);
  };
  const label = FORMATS.find(f => f.id === format)?.label ?? "";

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        className="sm:max-w-[480px]"
        aria-describedby={undefined}
        onOpenAutoFocus={event => {
          // Focus starts on the title, so the dialog is read from the top.
          event.preventDefault();
          title.current?.focus();
        }}
        onCloseAutoFocus={event => {
          // Back on Export, whichever way the dialog closed.
          if (!returnFocus?.current) return;
          event.preventDefault();
          returnFocus.current.focus();
        }}
      >
        <DialogTitle ref={title} tabIndex={-1} className="focus:outline-none">
          Export this view
        </DialogTitle>
        <div className="grid gap-1 rounded-lg border border-border bg-card px-3 py-2.5 text-sm">
          <span>{viewSummary(view)}</span>
          <span className="text-[12.5px] text-muted-foreground">
            Every row in this view that you can see, newest first, however many
            there are.
          </span>
        </div>
        <fieldset className="grid gap-2" disabled={busy}>
          <legend id={legend} className="mb-2 text-[13px] font-medium">
            Format
          </legend>
          <RadioGroup
            aria-labelledby={legend}
            value={format}
            onValueChange={value =>
              setFormat(value === "json" ? "json" : "csv")
            }
            className="grid gap-2"
          >
            {FORMATS.map(choice => (
              <label
                key={choice.id}
                className="grid cursor-pointer grid-cols-[16px_minmax(0,1fr)] items-start gap-x-2 text-[13.5px]"
              >
                <RadioGroupItem
                  value={choice.id}
                  aria-labelledby={`${legend}-${choice.id}-name`}
                  aria-describedby={`${legend}-${choice.id}`}
                  className="mt-0.5"
                />
                <span id={`${legend}-${choice.id}-name`}>{choice.label}</span>
                <span
                  id={`${legend}-${choice.id}`}
                  className="col-start-2 text-[12.5px] text-muted-foreground"
                >
                  {choice.hint}
                </span>
              </label>
            ))}
          </RadioGroup>
          {format === "csv" ? (
            <p className="text-[12.5px] text-muted-foreground">{CSV_NOTE}</p>
          ) : null}
        </fieldset>
        <ul className="grid list-disc gap-0.5 pl-[18px] text-[13px] text-muted-foreground">
          <li>
            The columns are what a row’s details show. No content, values or
            secrets.
          </li>
          <li>{ownerNote(isSuperAdmin)}</li>
          <li>The export itself is recorded in the Activity log.</li>
        </ul>
        {phase.kind === "failed" ? (
          <Failed message={phase.message} onRetry={begin} />
        ) : null}
        <PhaseLine phase={phase} lineRef={line} />
        <DialogFooter className="gap-2">
          <Button
            ref={cancel}
            type="button"
            variant="outline"
            onClick={() => close(false)}
            disabled={phase.kind === "stopped"}
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={busy || phase.kind === "stopped"}
            onClick={begin}
          >
            {busy ? (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            ) : (
              <Download className="size-4" aria-hidden />
            )}
            {busy ? "Exporting…" : `Export ${label}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The header's Export button and its dialog. Unavailable while the list is
 * loading or failed, and on a new site's empty log, as there is nothing in
 * view to export.
 */
export function ActivityLogExport({
  view,
}: {
  view: ActivityLogView;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={button}
        type="button"
        variant="outline"
        aria-haspopup="dialog"
        disabled={view.loading || view.failed || view.empty}
        onClick={() => setOpen(true)}
      >
        <Download className="size-4" aria-hidden />
        Export
      </Button>
      <ExportDialog
        open={open}
        onOpenChange={setOpen}
        view={view}
        returnFocus={button}
      />
    </>
  );
}
