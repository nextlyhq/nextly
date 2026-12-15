"use client";

/**
 * The design changes a refused screen-size change waits on, in its refused
 * step: each named with its old and new value, and Publish design changes
 * and Discard right there, so the author is not sent to the builder's Design
 * panel and back.
 *
 * Removing a screen size, or undoing a removal, changes the shared styles
 * that hold values under it; while a style's change waits for Publish the
 * server refuses it (`site-style-storage`). This shows only while one does,
 * and acts on every waiting change, as the Design panel's list does, so a
 * style is never published apart from a value it uses. Once they are
 * published or discarded, `onDone` returns the author to the screen sizes,
 * their edit kept, to save it (or undo the removal) again.
 *
 * @module admin/editor/site-settings/waiting-design-changes
 * @experimental
 */
import { usePluginClientConfig } from "@nextlyhq/plugin-sdk/admin";
import { Button } from "@nextlyhq/ui";
import { useEffect, useMemo, useState, type JSX } from "react";

import { readSiteStyleRecord } from "../../../site-style-record";
import { useDesignChanges, type DesignChanges } from "../design/design-changes";
import {
  DESIGN_CHANGES_WORDS,
  DesignChangeText,
} from "../design/publish-design-changes";
import { PLUGIN_SOURCE } from "../mount/stored-document";

/** The words this block says, in one place for its tests. */
export const WAITING_DESIGN_CHANGES_WORDS = {
  lead: (count: number): string =>
    count === 1
      ? "This design change isn't published yet:"
      : `These ${String(count)} design changes aren't published yet:`,
  then: (again: string): string =>
    `Publish or discard them here, then ${again}.`,
  saveAgain: "save the screen sizes again",
  undoAgain: "undo the removal again",
  publish: "Publish design changes",
  discard: "Discard",
} as const;

/** What a refused step is in the middle of: a publish or a discard. */
type Busy = null | "publish" | "discard";

/** A failure's words, or `fallback` where it has none. */
function wordsOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== ""
    ? error.message
    : fallback;
}

/**
 * Whether the opening read is still being made: every held save written and
 * the site style read afresh, so what the block names is what a publish
 * names back. A read that fails says so through `fail`.
 */
function useSettling(
  settle: DesignChanges["settle"],
  fail: (words: string) => void
): boolean {
  const [settling, setSettling] = useState(true);
  useEffect(() => {
    let live = true;
    settle()
      .catch((error: unknown) => {
        if (live) fail(wordsOf(error, "The design changes couldn't be read."));
      })
      .finally(() => {
        if (live) setSettling(false);
      });
    return () => {
      live = false;
    };
    // Made once, as the block appears: both are kept steady by their owners.
  }, [settle, fail]);
  return settling;
}

/**
 * The block's buttons: Discard and Publish design changes, or the question
 * Discard asks first; for someone who may not change the design, why there
 * are none.
 */
function WaitingActions({
  count,
  mayChange,
  again,
  working,
  busy,
  onDiscard,
  onPublish,
}: {
  count: number;
  mayChange: boolean;
  again: string;
  working: boolean;
  busy: Busy;
  onDiscard: () => void;
  onPublish: () => void;
}): JSX.Element {
  const [asking, setAsking] = useState(false);
  if (!mayChange) {
    return (
      <p className="nx-pb-setting__note">{DESIGN_CHANGES_WORDS.readOnly}</p>
    );
  }
  if (asking) {
    return (
      <div className="nx-pb-design-changes__footer">
        <p className="nx-pb-design-changes__ask">
          {DESIGN_CHANGES_WORDS.discardAllAsk(count)}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={working}
          onClick={() => setAsking(false)}
        >
          {DESIGN_CHANGES_WORDS.keep}
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={working}
          onClick={onDiscard}
        >
          {busy === "discard"
            ? DESIGN_CHANGES_WORDS.working
            : DESIGN_CHANGES_WORDS.discardAll}
        </Button>
      </div>
    );
  }
  return (
    <>
      <p className="nx-pb-setting__note">
        {WAITING_DESIGN_CHANGES_WORDS.then(again)}
      </p>
      <div className="nx-pb-design-changes__footer">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={working}
          onClick={() => setAsking(true)}
        >
          {WAITING_DESIGN_CHANGES_WORDS.discard}
        </Button>
        <Button type="button" size="sm" disabled={working} onClick={onPublish}>
          {busy === "publish"
            ? DESIGN_CHANGES_WORDS.working
            : WAITING_DESIGN_CHANGES_WORDS.publish}
        </Button>
      </div>
    </>
  );
}

/**
 * The block over a given set of changes: drawn by tests as it is. Nothing
 * while no shared style's change waits, since then the refusal was for
 * another reason.
 */
export function WaitingDesignChangesView({
  changes,
  again,
  onDone,
}: {
  changes: DesignChanges;
  /** What the author does once they are: "save the screen sizes again". */
  again: string;
  /** Called once the changes are published or discarded. */
  onDone: () => void;
}): JSX.Element | null {
  const { items, mayChange, settle, publish, discard } = changes;
  const [busy, setBusy] = useState<Busy>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const settling = useSettling(settle, setProblem);

  if (!items.some(item => item.key.startsWith("style:"))) return null;

  const run = async (what: Exclude<Busy, null>, act: () => Promise<void>) => {
    setBusy(what);
    setProblem(null);
    try {
      await act();
      onDone();
    } catch (error) {
      setProblem(wordsOf(error, "The design changes couldn't be changed."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="nx-pb-waiting-changes" data-waiting-design-changes="">
      <p className="nx-pb-setting__note">
        {WAITING_DESIGN_CHANGES_WORDS.lead(items.length)}
      </p>
      <ul className="nx-pb-design-changes__rows nx-pb-waiting-changes__rows">
        {items.map(item => (
          <li
            key={item.key}
            className="nx-pb-design-changes__row"
            data-design-change={item.key}
          >
            <DesignChangeText item={item} />
          </li>
        ))}
      </ul>
      {problem === null ? null : (
        <p role="alert" className="nx-pb-design-changes__problem">
          {problem}
        </p>
      )}
      <WaitingActions
        count={items.length}
        mayChange={mayChange}
        again={again}
        working={settling || busy !== null}
        busy={busy}
        onDiscard={() => void run("discard", () => discard(items))}
        onPublish={() => void run("publish", () => publish(items))}
      />
    </div>
  );
}

/**
 * The block as a refused step draws it: the waiting changes from the one
 * read of the site style, shown against the site's code. A discard here
 * reloads nothing: no studio is open on this screen unless the builder's,
 * which remounts on its history.
 */
export function WaitingDesignChanges({
  again,
  onDone,
}: {
  again: string;
  onDone: () => void;
}): JSX.Element | null {
  const config = usePluginClientConfig(PLUGIN_SOURCE);
  const defaults = useMemo(
    () => readSiteStyleRecord(config?.siteStyle),
    [config]
  );
  const changes = useDesignChanges(defaults, { reloadWhereNoEditor: false });
  return (
    <WaitingDesignChangesView changes={changes} again={again} onDone={onDone} />
  );
}
