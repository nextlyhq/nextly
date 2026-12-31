"use client";

/**
 * A part's history on the Instructions page: History (n), which shows its
 * versions, newest first, each with when and by whom; and an older version
 * opened beside the text as it stands, with Restore, which puts that
 * version's text back in the draft. Nothing is saved until Save changes.
 *
 * @module admin/client/VersionHistory
 */
import {
  apiErrorMessage,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  usePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { useEffect, useId, useRef, useState, type JSX } from "react";

import {
  AI_PACKAGE,
  AI_ROUTES,
  type HistoryPart,
  type InstructionHistoryAnswer,
  type InstructionVersionAnswer,
  type PeopleView,
} from "../contract";

import { HistoryIcon } from "./instruction-parts";
import { Refusal } from "./parts";
import { isFresh, useAIRead } from "./reads";

/** When a version was saved, as the history writes it: `12 Nov, 10:12`. */
function savedWhen(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** The people the versions name, read once each. */
function useSaverNames(ids: readonly string[]) {
  const unique = [...new Set(ids)];
  const read = usePluginRoute<PeopleView>({
    plugin: AI_PACKAGE,
    path: `${AI_ROUTES.people}?ids=${unique.map(encodeURIComponent).join(",")}`,
    enabled: unique.length > 0,
  });
  return (id: string | null): string => {
    if (id === null) return "the site";
    return read.data?.people[id] ?? "Someone no longer on the site";
  };
}

/** An older version beside the text as it stands, with Restore. */
function VersionDialog({
  part,
  version,
  when,
  current,
  partName,
  onRestore,
  onClose,
}: {
  part: HistoryPart;
  version: number;
  when: string;
  current: string;
  partName: string;
  onRestore: (text: string) => void;
  onClose: () => void;
}): JSX.Element {
  // Read afresh each time it opens, and shown only once fresh. A version is
  // named by its part and number alone, and an instruction removed and made
  // again numbers its versions anew, so a cached answer may hold the removed
  // one's text.
  const read = useAIRead<InstructionVersionAnswer>(
    AI_ROUTES.version(part, version),
    { fresh: true }
  );
  const text = isFresh(read) ? (read.data?.text ?? null) : null;
  return (
    <Dialog open onOpenChange={next => (next ? undefined : onClose())}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{`${partName}, version of ${when}`}</DialogTitle>
          <DialogDescription>
            Restore puts this version’s text back. Nothing changes until you
            save.
          </DialogDescription>
        </DialogHeader>
        {read.error ? (
          <Refusal>
            {apiErrorMessage(read.error, "This version couldn’t be read.")}
          </Refusal>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid content-start gap-1.5">
              <h3 className="text-sm font-semibold text-foreground">
                This version
              </h3>
              <p className="whitespace-pre-wrap break-words rounded-md border border-border bg-background p-3 text-sm text-foreground">
                {text === null ? "Reading…" : text || "(empty)"}
              </p>
            </div>
            <div className="grid content-start gap-1.5">
              <h3 className="text-sm font-semibold text-foreground">Now</h3>
              <p className="whitespace-pre-wrap break-words rounded-md border border-border bg-background p-3 text-sm text-foreground">
                {current || "(empty)"}
              </p>
            </div>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button
            type="button"
            aria-disabled={text === null || undefined}
            onClick={() => {
              if (text !== null) onRestore(text);
            }}
          >
            Restore
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * History (n) for one part, and the list it opens. Read again whenever
 * `revision` changes, as it does after a save, so the newest version
 * counts.
 */
export function VersionHistory({
  part,
  partName,
  current,
  revision,
  onRestore,
}: {
  part: HistoryPart;
  /** The part's name in the version dialog's title: "Brand voice". */
  partName: string;
  /** The text as it stands in the draft, shown beside an older version. */
  current: string;
  revision: number;
  onRestore: (text: string) => void;
}): JSX.Element | null {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [viewing, setViewing] = useState<{
    version: number;
    when: string;
  } | null>(null);
  const history = usePluginRoute<InstructionHistoryAnswer>({
    plugin: AI_PACKAGE,
    path: AI_ROUTES.history(part),
    staleTime: 0,
  });
  const { refetch } = history;
  // Once for each save. The read's `refetch` is a new function on every
  // render, so the effect runs often; the revision last read again keeps it
  // from asking again, which would otherwise ask on every answer, forever.
  const readAt = useRef(revision);
  useEffect(() => {
    if (readAt.current === revision) return;
    readAt.current = revision;
    refetch();
  }, [revision, refetch]);
  const entries = history.data?.items ?? [];
  const nameOf = useSaverNames(
    open ? entries.flatMap(each => (each.savedBy ? [each.savedBy] : [])) : []
  );
  if (history.error) {
    return (
      <Refusal>
        {apiErrorMessage(history.error, "The history couldn’t be read.")}
      </Refusal>
    );
  }
  if (entries.length === 0) return null;
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(value => !value)}
        className="gap-1.5 px-2"
      >
        <HistoryIcon />
        {`History (${String(entries.length)})`}
      </Button>
      {open ? (
        <ul
          id={listId}
          className="m-0 w-full basis-full list-none divide-y divide-border rounded-lg border border-border p-0"
        >
          {entries.map((entry, index) => {
            const when = savedWhen(entry.savedAt);
            const version = entry.version;
            return (
              <li
                key={`${String(version)}-${entry.savedAt}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2 text-sm"
              >
                <span className="min-w-0 flex-1 text-muted-foreground">
                  <span className="font-medium text-foreground">{when}</span>
                  {` · ${nameOf(entry.savedBy)}`}
                  {index === 0
                    ? " · this version"
                    : version === 1
                      ? " · first version"
                      : ""}
                </span>
                {index === 0 || version === null ? null : (
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-6 px-0"
                    aria-label={`View the version of ${when}`}
                    onClick={() => setViewing({ version, when })}
                  >
                    View
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {viewing === null ? null : (
        <VersionDialog
          part={part}
          version={viewing.version}
          when={viewing.when}
          current={current}
          partName={partName}
          onRestore={text => {
            setViewing(null);
            onRestore(text);
          }}
          onClose={() => setViewing(null)}
        />
      )}
    </>
  );
}
