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
import {
  apiErrorMessage,
  usePluginClientConfig,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { useCan } from "@nextlyhq/plugin-sdk/client";
import { useCallback, useMemo } from "react";

import { PAGE_BUILDER_PLUGIN_NAME } from "../../../library-contract";
import type { SiteStyleData } from "../../../site-style";
import {
  codeDesignValues,
  DESIGN_CHANGES_DISCARD_ROUTE_PATH,
  DESIGN_CHANGES_PUBLISH_ROUTE_PATH,
  designChangeLines,
  designChangeList,
  designValueName,
  NO_DESIGN_CHANGES,
  type DesignChange,
  type DesignChangeLine,
  type DesignChangesDiscardRequest,
  type DesignChangesPublishRequest,
  type EditorSiteStyle,
} from "../../../site-style-drafts";
import { readSiteStyleRecord } from "../../../site-style-record";
import { useHeldSiteStyle } from "../../site-style-client";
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

/** An error carrying words fit to show an author. */
function shownError(error: unknown, fallback: string): Error {
  return new Error(apiErrorMessage(error, fallback));
}

/** The waiting design changes, and publishing and discarding them. */
export function useDesignChanges(): DesignChanges {
  const clientConfig = usePluginClientConfig(PAGE_BUILDER_PLUGIN_NAME);
  const defaults = useMemo(
    () => readSiteStyleRecord(clientConfig?.siteStyle),
    [clientConfig]
  );
  const { data, refetch, readFresh } = useStoredSiteStyle();
  const held = useHeldSiteStyle();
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
      const body: DesignChangesPublishRequest = {
        changes: chosen.map(({ change }) => ({
          key: change.key,
          before: change.before,
          after: change.after,
        })),
      };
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
      const body: DesignChangesDiscardRequest = {
        changes: chosen.map(({ change }) => ({
          key: change.key,
          after: change.after,
        })),
      };
      try {
        await writePluginRoute({
          plugin: PAGE_BUILDER_PLUGIN_NAME,
          path: DESIGN_CHANGES_DISCARD_ROUTE_PATH,
          body,
        });
      } catch (error) {
        throw shownError(error, "The design changes couldn't be discarded.");
      } finally {
        await refetch();
      }
    },
    [refetch]
  );
  return { items, mayChange, settle, publish, discard };
}
