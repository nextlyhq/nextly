"use client";

/**
 * Says what happens to the files visitors sent before files were private,
 * still in the media library: how many move into private storage, which
 * stay and why, and what the site's owner can do about the ones that stay.
 * A person who may change forms can start the move now rather than wait for
 * the background run. Nothing is drawn once there is nothing to say, while
 * it loads, or if it cannot be read.
 *
 * @module admin/components/visitor-files-move-notice
 */

import { Alert, AlertDescription, AlertTitle, Button } from "@nextlyhq/ui";
import { FolderLock } from "lucide-react";
import { type JSX, useCallback, useEffect, useState } from "react";

const MOVE_ROUTE =
  "/admin/api/plugins/@nextlyhq/plugin-form-builder/visitor-files-move";

/** The move's dry run, as the route answers it. */
interface MoveReport {
  willMove?: number;
  willMoveKeepOriginal?: number;
  originalsInUse?: number;
  stay?: { type: number; size: number; missing: number };
  complete?: boolean;
  canMove: boolean;
  mayMove: boolean;
  docs: string;
}

/** `count` files, in words. */
function files(count: number): string {
  return count === 1 ? "1 file" : `${count} files`;
}

/** `one` for a single file, `many` for more. */
function pick(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/** The report, read once per mount, and a way to run the move now. */
function useMoveReport() {
  const [report, setReport] = useState<MoveReport | undefined>();
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void fetch(MOVE_ROUTE, { credentials: "include" })
      .then(response =>
        response.ok ? (response.json() as Promise<MoveReport>) : undefined
      )
      .then(body => {
        if (!cancelled) setReport(body);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  const moveNow = useCallback(async () => {
    setMoving(true);
    try {
      const response = await fetch(MOVE_ROUTE, {
        method: "POST",
        credentials: "include",
      });
      if (response.ok) setReport((await response.json()) as MoveReport);
    } finally {
      setMoving(false);
    }
  }, []);
  return { report, moving, moveNow };
}

/** What will move, and where. */
function MovingLine({ report }: { report: MoveReport }): JSX.Element | null {
  const toMove = (report.willMove ?? 0) + (report.willMoveKeepOriginal ?? 0);
  if (toMove === 0) return null;
  const kept = report.willMoveKeepOriginal ?? 0;
  const about = report.complete === false ? "At least " : "";
  return (
    <li>
      {about}
      {files(toMove)} visitors sent through your forms{" "}
      {pick(toMove, "is", "are")} still in the media library.{" "}
      {report.canMove
        ? "They are moving into private storage in the background, where only people who can read submissions can open them."
        : "They will move into private storage once your site can keep files privately."}
      {kept > 0
        ? ` ${files(kept)} will also stay in the media library, because your site uses ${pick(kept, "it", "them")}, for example on a page.`
        : ""}
    </li>
  );
}

/** Originals already moved that the site still uses. */
function InUseLine({ count }: { count: number }): JSX.Element | null {
  if (count === 0) return null;
  return (
    <li>
      {files(count)} already moved but {pick(count, "is", "are")} still in the
      media library too, because your site uses {pick(count, "it", "them")}, for
      example on a page. Each is deleted from the media library once nothing
      uses it. If one should not be public, remove it from where it is used.
    </li>
  );
}

/** Files of a type private files never take. */
function TypeLine({ count }: { count: number }): JSX.Element | null {
  if (count === 0) return null;
  return (
    <li>
      {files(count)} can&apos;t be kept privately because of{" "}
      {pick(count, "its", "their")} type (such as SVG or HTML, which a browser
      can run), so {pick(count, "it stays", "they stay")} in the media library.
      Open {pick(count, "it from its submission", "each from its submission")},
      and delete any that should not be public from the media library.
    </li>
  );
}

/** Files over the size limit. */
function SizeLine({ count }: { count: number }): JSX.Element | null {
  if (count === 0) return null;
  return (
    <li>
      {files(count)} {pick(count, "is", "are")} larger than the size limit for
      visitors&apos; files, so {pick(count, "it stays", "they stay")} in the
      media library. Ask your site&apos;s developer to raise the limit to move{" "}
      {pick(count, "it", "them")}, or delete any that should not be public from
      the media library.
    </li>
  );
}

/** Files whose stored file is gone. */
function MissingLine({ count }: { count: number }): JSX.Element | null {
  if (count === 0) return null;
  return (
    <li>
      {files(count)} can&apos;t be moved: the stored file is missing from the
      media library.
    </li>
  );
}

/** Whether the report has anything to say. */
function hasNews(report: MoveReport): boolean {
  const stay = report.stay ?? { type: 0, size: 0, missing: 0 };
  return (
    (report.willMove ?? 0) +
      (report.willMoveKeepOriginal ?? 0) +
      (report.originalsInUse ?? 0) +
      stay.type +
      stay.size +
      stay.missing >
    0
  );
}

/** The notice, or nothing while there is nothing to say. */
export function VisitorFilesMoveNotice(): JSX.Element | null {
  const { report, moving, moveNow } = useMoveReport();
  if (!report || !hasNews(report)) return null;
  const stay = report.stay ?? { type: 0, size: 0, missing: 0 };
  const toMove = (report.willMove ?? 0) + (report.willMoveKeepOriginal ?? 0);
  return (
    <Alert variant={report.canMove ? "info" : "warning"} role="status">
      <FolderLock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      {/* Title over text, beside the icon, as the alert lays them out. */}
      <div className="min-w-0 flex-1 space-y-2">
        <AlertTitle>Files sent before files were private</AlertTitle>
        <AlertDescription>
          <ul className="list-disc space-y-1 pl-4">
            <MovingLine report={report} />
            <InUseLine count={report.originalsInUse ?? 0} />
            <TypeLine count={stay.type} />
            <SizeLine count={stay.size} />
            <MissingLine count={stay.missing} />
          </ul>
          {report.canMove ? null : (
            <a
              href={report.docs}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-block underline underline-offset-4"
            >
              How to set up private storage
            </a>
          )}
        </AlertDescription>
        {report.canMove && report.mayMove && toMove > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={moving}
            onClick={() => void moveNow()}
          >
            {moving ? "Moving…" : "Move now"}
          </Button>
        ) : null}
      </div>
    </Alert>
  );
}
