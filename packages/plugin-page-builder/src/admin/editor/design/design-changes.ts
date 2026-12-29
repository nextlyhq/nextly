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
  resolveSiteTokens,
  tokenIdentity,
  type NamedClass,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { apiErrorMessage, writePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { PAGE_BUILDER_PLUGIN_NAME } from "../../../library-contract";
import { resolveSiteStyle, type SiteStyleData } from "../../../site-style";
import {
  codeDesignValues,
  DESIGN_CHANGES_DISCARD_ROUTE_PATH,
  DESIGN_CHANGES_PUBLISH_ROUTE_PATH,
  designChangeLines,
  designChangeList,
  designChangeMark,
  designValueName,
  NO_DESIGN_CHANGES,
  publishedSections,
  type DesignChange,
  type DesignChangeLine,
  type DesignChangeMark,
  type DesignChangesDiscardRequest,
  type DesignChangesPublishRequest,
  type EditorSiteStyle,
} from "../../../site-style-drafts";
import { readSiteStyleRecord } from "../../../site-style-record";
import {
  SiteStyleHistoryContext,
  useHeldSiteStyle,
} from "../../site-style-client";
import { useStoredSiteStyle } from "../../site-style-read";
import { useMayChangeDesign } from "../editor-rights";

import { StyleRevisionContext } from "./site-style-history";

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

/**
 * One fresh read of the waiting changes, with the site's shared styles and
 * variables as the builder draws them in that read: the styles a page draws
 * with, and the variables they name, are judged against the same read that
 * says which of them wait.
 */
export interface SettledDesignChanges {
  readonly items: readonly DesignChangeItem[];
  /** The site's shared styles, its code's and its stored ones, as drawn. */
  readonly classes: readonly NamedClass[];
  /** The site's variables, every tier, as drawn. */
  readonly tokens: SiteTokenSet;
  /**
   * The variables the live site defines, by identity, every tier: the
   * sections with every waiting change put back, as a visitor's CSS is
   * compiled. A variable made since it last published is not among them.
   */
  readonly liveVariables: ReadonlySet<string>;
  /**
   * The live site's shared styles, every tier, read from the same live
   * sections: which style is each block type's default ★ until a publish
   * moves it. A style made since it last published is not among them.
   */
  readonly liveClasses: readonly NamedClass[];
  /**
   * The live site's text rows, read from the same live sections: which text
   * style each of a visitor's headings and paragraphs follows.
   */
  readonly liveSiteText: SiteTokenSet["siteText"];
}

/**
 * The waiting changes of one read, with the styles and variables it draws,
 * and the variables and styles live: what a fresh read (`settleWithClasses`)
 * answers.
 */
export function settledOf(
  read: EditorSiteStyle | undefined,
  defaults: SiteStyleData | undefined
): SettledDesignChanges {
  // Over the code's tier, as the canvas draws the site: a style or a
  // variable the code defines is drawn as one stored is.
  const drawn = resolveSiteStyle(defaults, readSiteStyleRecord(read));
  // One live reading gives both the variables and the styles live.
  const live = liveSiteOf(read, defaults);
  const liveTokens = resolveSiteTokens(live.tokens);
  return {
    items: designChangeItems(read, defaults),
    classes: drawn.classes ?? [],
    tokens: resolveSiteTokens(drawn.tokens),
    liveVariables: new Set(liveTokens.tokens.map(tokenIdentity)),
    liveClasses: live.classes ?? [],
    liveSiteText: liveTokens.siteText,
  };
}

/**
 * The live site, every tier: the sections with every waiting change put
 * back, over the code's tier, as a visitor's CSS is compiled.
 */
function liveSiteOf(
  read: EditorSiteStyle | undefined,
  defaults: SiteStyleData | undefined
): SiteStyleData {
  let live: unknown;
  if (read !== undefined) {
    const { designChanges, ...sections } = read;
    live = publishedSections(sections, designChanges ?? NO_DESIGN_CHANGES);
  }
  return resolveSiteStyle(defaults, readSiteStyleRecord(live));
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
  /** The same read as `settle`, with the shared styles it holds. */
  readonly settleWithClasses: () => Promise<SettledDesignChanges>;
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
  /**
   * Whether the site style is read as the screen mounts (the default), or
   * only once the waiting changes are asked for (`settle`): the page's
   * Publish asks only as a page is published, so opening an entry reads
   * nothing of the site's design.
   */
  readonly readOnMount?: boolean;
}

/**
 * The waiting design changes, and publishing and discarding them, shown
 * against `defaults`, the site's code tier as the editor reads it.
 */
export function useDesignChanges(
  defaults: SiteStyleData | undefined,
  { reloadWhereNoEditor = true, readOnMount = true }: DesignChangesOptions = {}
): DesignChanges {
  const { data, refetch, readFresh } = useStoredSiteStyle({ readOnMount });
  const held = useHeldSiteStyle();
  const history = useContext(SiteStyleHistoryContext);
  const { rewritten: rewrittenHere } = useContext(StyleRevisionContext);
  const mayChange = useMayChangeDesign();
  const items = useMemo(
    () => designChangeItems(data, defaults),
    [data, defaults]
  );
  const settleWithClasses = useCallback(async () => {
    await held.release();
    return settledOf(await readFresh(), defaults);
  }, [held, readFresh, defaults]);
  const settle = useCallback(
    async () => (await settleWithClasses()).items,
    [settleWithClasses]
  );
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
      // Where no editor holds them, the screen says which part of it shows
      // them (the admin's Settings page: its Fonts tab), else it is read
      // afresh; a screen that draws none of them keeps what it shows.
      if (history?.rewritten !== undefined) history.rewritten();
      else if (rewrittenHere !== undefined) rewrittenHere();
      else if (reloadWhereNoEditor) window.location.reload();
    },
    [refetch, history, rewrittenHere, reloadWhereNoEditor]
  );
  return { items, mayChange, settle, settleWithClasses, publish, discard };
}

/**
 * Where a screen's opening read of the waiting changes stands: not asked,
 * being made, made, or failed. Only a made read lets the changes be
 * published or discarded, since a failed one leaves the earlier answer,
 * which may lack the edit just saved.
 */
export type SettlePhase = "idle" | "settling" | "ready" | "failed";

/** A screen's opening read of the waiting changes, and asking it again. */
export interface SettleState {
  readonly phase: SettlePhase;
  /** Why the read failed, while it has. */
  readonly problem: string | null;
  /** Makes the read (again): held saves written, the site style read afresh. */
  readonly start: () => void;
  /** Forgets the read, as a list closing does. */
  readonly reset: () => void;
}

/** What a failed opening read says. */
export const SETTLE_FAILED =
  "The design changes couldn't be read. Try again to see what waits.";

/**
 * The opening read the list and Settings' refused step both make before
 * they act: the one place that decides whether their buttons may act. An
 * answer for a read since replaced, or for a screen gone, changes nothing.
 */
export function useSettle(settle: DesignChanges["settle"]): SettleState {
  const [phase, setPhase] = useState<SettlePhase>("idle");
  const [problem, setProblem] = useState<string | null>(null);
  const turn = useRef(0);
  useEffect(
    () => () => {
      turn.current += 1;
    },
    []
  );
  const start = useCallback(() => {
    const asked = ++turn.current;
    setPhase("settling");
    setProblem(null);
    settle().then(
      () => {
        if (turn.current === asked) setPhase("ready");
      },
      () => {
        if (turn.current !== asked) return;
        // The read's own words name a transport fault; what the author
        // needs is that nothing can act yet, and how to go on.
        setProblem(SETTLE_FAILED);
        setPhase("failed");
      }
    );
  }, [settle]);
  const reset = useCallback(() => {
    turn.current += 1;
    setPhase("idle");
    setProblem(null);
  }, []);
  return { phase, problem, start, reset };
}
