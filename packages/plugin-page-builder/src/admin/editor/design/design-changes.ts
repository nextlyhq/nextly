/**
 * The design changes waiting to be published, as the editor lists them, and
 * publishing or discarding them.
 *
 * Read from the editor's one read of the site style (`useStoredSiteStyle`),
 * the same answer the canvas draws, so the list and the canvas never
 * disagree. Each change is named and shown as an author knows it: against the
 * site's code, so a value the site took from the code shows the code's value
 * rather than "Not set" (`site-style-drafts`).
 *
 * @module admin/editor/design/design-changes
 */
import { apiErrorMessage, writePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import { useCan } from "@nextlyhq/plugin-sdk/client";
import { useCallback, useContext, useMemo } from "react";

import { PAGE_BUILDER_PLUGIN_NAME } from "../../../library-contract";
import type { SiteStyleData } from "../../../site-style";
import {
  codeDesignValues,
  DESIGN_CHANGES_DISCARD_ROUTE_PATH,
  DESIGN_CHANGES_PUBLISH_ROUTE_PATH,
  designChangeLines,
  designChangeList,
  designChangeMark,
  designValueName,
  NO_DESIGN_CHANGES,
  type DesignChange,
  type DesignChangeLine,
  type DesignChangeMark,
  type DesignChangesDiscardRequest,
  type DesignChangesPublishRequest,
  type EditorSiteStyle,
} from "../../../site-style-drafts";
import {
  SiteStyleHistoryContext,
  useHeldSiteStyle,
} from "../../site-style-client";
import { useStoredSiteStyle } from "../../site-style-read";

/** One waiting change as the list shows it. */
export interface DesignChangeItem {
  readonly key: string;
  /** What the value is called: "Brand color", "Heading 1 text". */
  readonly name: string;
  /** Its old and new value, a line per part that differs. */
  readonly lines: readonly DesignChangeLine[];
  /** The change as the server lists it, which a publish names back. */
  readonly change: DesignChange;
}

/** One side of a change as the author sees it: the stored value, else the code's. */
function shownSide(
  side: DesignChange["before"],
  code: ReadonlyMap<string, unknown>,
  key: string
): { has: boolean; value?: unknown } {
  if (side.had) return { has: true, value: side.value };
  return code.has(key) ? { has: true, value: code.get(key) } : { has: false };
}

/** The waiting changes of one read, oldest first, each named and shown. */
export function designChangeItems(
  stored: EditorSiteStyle | undefined,
  defaults: SiteStyleData | undefined
): DesignChangeItem[] {
  if (stored === undefined) return [];
  const list = designChangeList(
    stored,
    stored.designChanges ?? NO_DESIGN_CHANGES
  );
  if (list.length === 0) return [];
  const code = codeDesignValues(defaults);
  return list.map(change => {
    const from = shownSide(change.before, code, change.key);
    const to = shownSide(change.after, code, change.key);
    return {
      key: change.key,
      name: designValueName(change.key, [to.value, from.value]),
      lines: designChangeLines(change.key, from, to),
      change,
    };
  });
}

/** What the editor can do with the waiting design changes. */
export interface DesignChanges {
  /** The changes waiting, oldest first; empty until the read has answered. */
  readonly items: readonly DesignChangeItem[];
  /** Whether this person may publish or discard them (Design's update). */
  readonly mayChange: boolean;
  /**
   * Writes every Design save still held for the author's pause, then reads
   * the site style again, and answers the changes waiting then: what a list
   * about to be shown, or a publish about to be offered, is made from.
   */
  readonly settle: () => Promise<readonly DesignChangeItem[]>;
  /** Publishes `items`, as listed; rejects with the server's words. */
  readonly publish: (items: readonly DesignChangeItem[]) => Promise<void>;
  /** Discards `items`, as listed; rejects with the server's words. */
  readonly discard: (items: readonly DesignChangeItem[]) => Promise<void>;
}

/** The changes as a publish or a discard names them: by the marks listed. */
function marksOf(items: readonly DesignChangeItem[]): DesignChangeMark[] {
  return items.map(({ change }) => designChangeMark(change));
}

/** An error carrying words fit to show an author. */
function shownError(error: unknown, fallback: string): Error {
  return new Error(apiErrorMessage(error, fallback));
}

/** How a screen showing the waiting changes takes a discard. */
export interface DesignChangesOptions {
  /**
   * Whether a screen with no editor holding the values (no history) is read
   * afresh after a discard, as the Fonts page is, where everything shown is
   * the discarded value. False where nothing on the screen draws them (the
   * Settings screen), so a draft held on another of its tabs is kept.
   */
  readonly reloadWhereNoEditor?: boolean;
}

/**
 * The waiting design changes, and publishing and discarding them, shown
 * against `defaults`, the site's code tier as the editor reads it.
 */
export function useDesignChanges(
  defaults: SiteStyleData | undefined,
  { reloadWhereNoEditor = true }: DesignChangesOptions = {}
): DesignChanges {
  const { data, refetch, readFresh } = useStoredSiteStyle();
  const held = useHeldSiteStyle();
  const history = useContext(SiteStyleHistoryContext);
  const mayChange = useCan("update-site-style");
  const items = useMemo(
    () => designChangeItems(data, defaults),
    [data, defaults]
  );
  const settle = useCallback(async () => {
    await held.release();
    return designChangeItems(await readFresh(), defaults);
  }, [held, readFresh, defaults]);
  const publish = useCallback(
    async (chosen: readonly DesignChangeItem[]) => {
      const body: DesignChangesPublishRequest = { changes: marksOf(chosen) };
      try {
        await writePluginRoute({
          plugin: PAGE_BUILDER_PLUGIN_NAME,
          path: DESIGN_CHANGES_PUBLISH_ROUTE_PATH,
          body,
        });
      } catch (error) {
        throw shownError(error, "The design changes couldn't be published.");
      } finally {
        // Published or refused, the list shows the site as it is now.
        await refetch();
      }
    },
    [refetch]
  );
  const discard = useCallback(
    async (chosen: readonly DesignChangeItem[]) => {
      const body: DesignChangesDiscardRequest = { changes: marksOf(chosen) };
      try {
        await writePluginRoute({
          plugin: PAGE_BUILDER_PLUGIN_NAME,
          path: DESIGN_CHANGES_DISCARD_ROUTE_PATH,
          body,
        });
      } catch (error) {
        // Refused, nothing was put back: the list shows the site as it is
        // now, and says why, with nothing remounted under it.
        await refetch();
        throw shownError(error, "The design changes couldn't be discarded.");
      }
      // Remounted only on a read that holds the values put back: a failed one
      // keeps the earlier answer, which still shows the discarded change.
      const read = await refetch();
      if (read.isError) {
        throw new Error(
          "The change was discarded, but the site style couldn't be read again. Reload to see it."
        );
      }
      // The studios hold their own copy of what they edit: once the read
      // holds the values put back, they remount on it, as after an undo.
      // Where no editor holds them (the Fonts page), the screen is read
      // afresh instead; everything on it is saved. A screen that draws none
      // of them keeps what it shows.
      if (history?.rewritten !== undefined) history.rewritten();
      else if (reloadWhereNoEditor) window.location.reload();
    },
    [refetch, history, reloadWhereNoEditor]
  );
  return { items, mayChange, settle, publish, discard };
}
