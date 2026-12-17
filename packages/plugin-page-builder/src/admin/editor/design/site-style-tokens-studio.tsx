"use client";

/**
 * The tokens studio: the Design panel's frame, which holds the variables an
 * author is editing and saves them as they are edited, and the Variables tab
 * that reads it. Also the hand-off from the Variables tab to the Shared styles
 * tab, which the studio holds because it surrounds every tab.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/design/site-style-tokens-studio
 */
import {
  resolveSiteTokens,
  type BlockDocument,
  type BreakpointSet,
  type ComponentLookup,
  type DocumentLimits,
  type NamedClass,
  type SiteTokenSet,
  type TokenMode,
} from "@nextlyhq/blocks-engine";
import {
  DESIGN_TAB_GROUPS,
  FluidRangeLocked,
  TokensPanel,
  type DesignTab,
  type EditClasses,
  type TokensPanelProps,
  useVariablesHeader,
  type VariablesStored,
  variableMatchesByTab,
} from "@nextlyhq/builder/shell";
import { usePluginClientConfig } from "@nextlyhq/plugin-sdk/admin";
import { useCan } from "@nextlyhq/plugin-sdk/client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import {
  codeLocks,
  resolveSiteStyle,
  siteSetting,
  tokenOverrideOf,
  tokenSaveOutcome,
  type SiteStyleData,
} from "../../../site-style";
import {
  readSiteStyleRecord,
  tokensKeptAfterRefusal,
} from "../../../site-style-record";
import { STARTER_DESIGN_VALUES } from "../../../site-style-starter";
import { sameStoredValue } from "../../../stored-json";
import { conflictWords } from "../../conflict-words";
import { PLUGIN_SOURCE } from "../../plugin-source";
import {
  SiteStyleHistoryContext,
  SiteStylePreviewContext,
  useFontCatalogueClient,
  useHeldSiteStyle,
  useSaveSiteStyle,
} from "../../site-style-client";
import { useShown } from "../../use-shown";
import {
  cleanUpUnused,
  useVariablesClient,
  type CleanUpResult,
} from "../../variables-client";

import { useDesignBrowse, useDesignHeaderSlot } from "./design-panel";
import { PublishDesignChangesInHeader } from "./publish-design-changes";
import { useOneStyleStep } from "./site-style-one-step";
import { usedOnPage, type PageDocument } from "./used-on-page";

/**
 * Where the fluid text range comes from, as the Text tab marks it: from the
 * one answer for every setting the code and the admin share, with what the
 * panel shows (an edit not stored yet included) read as the admin's change.
 * Nothing where the site's code sets no range.
 */
function fluidRangeFromCode(
  code: Pick<SiteStyleData, "tokens" | "locked"> | undefined,
  shown: SiteTokenSet | undefined
): Pick<TokensPanelProps, "fluidRangeFromCode"> {
  const layers = siteSetting(
    "fluidRange",
    code,
    shown === undefined ? undefined : { tokens: shown }
  );
  if (layers.code === undefined) return {};
  return {
    fluidRangeFromCode: {
      code: layers.code,
      changed: layers.changed,
      locked: layers.locked,
    },
  };
}

/**
 * The tokens studio, and the state that belongs to it rather than to the editor.
 *
 * Its own component because the token set an author is part-way through editing
 * is the STUDIO's business: the editor around it owns a document, and a panel's
 * unsaved half-state living in that editor is state with no reader outside one
 * branch of one render.
 *
 * Saved as it is edited rather than behind a save button. A token is site-wide,
 * so the canvas behind this panel is the preview — an unsaved edit would show
 * the author a page no visitor would see, with no other surface on which to
 * notice the difference.
 *
 * Shown at once and stored once the author pauses: each edit is held for the
 * pause, so a run of edits is one write and one step of undo, and it is
 * written at once when a variable's editor closes, the Variables tab or this
 * panel goes away, or the page is saved.
 *
 * It is the Design panel's FRAME rather than its Variables tab, because the
 * panel's header belongs to every tab: the import-and-export menu is drawn
 * into it from here, and an import made from the Fonts tab writes through the
 * same edits the Variables tab shows. The tab reads the studio through
 * {@link VariablesTab}.
 */
export function TokensStudio({
  merged,
  code,
  pending,
  classes,
  importing = {},
  opens,
  mode,
  children,
}: {
  /** The site's tokens as the canvas compiles them: config under stored. */
  merged: SiteTokenSet | undefined;
  /**
   * The site's code tier: the tokens it supplies, which the stored tier
   * layers over, and the settings it locks.
   */
  code: Pick<SiteStyleData, "tokens" | "locked"> | undefined;
  /** Whether the read is still in flight, as against having failed. */
  pending: boolean;
  /**
   * The site's shared styles, so one using a variable says what it sets with
   * it. Absent while they are being read.
   */
  classes?: readonly NamedClass[];
  /**
   * What an import's text styles are stored through and matched with, and
   * the page its offer to remove the starter values reads.
   */
  importing?: {
    /**
     * The editor's one class writer, which they are stored through, as one
     * step of the style history. Absent: an import brings in none.
     */
    onEditClasses?: EditClasses;
    /** The site's breakpoints once read. Absent while being read. */
    breakpoints?: BreakpointSet;
    /**
     * The page open in the editor, as it is now, so the offer sees a use
     * not yet saved. Absent: none.
     */
    openPage?: OpenPage;
  };
  /** Where a shared style or a block look using a variable opens. */
  opens?: StyleOpeners;
  /**
   * The mode the editor draws the canvas in, which the swatches show too.
   * Absent, they show the mode the canvas draws by itself.
   */
  mode?: TokenMode;
  /** The Design panel's tabs. */
  children: React.ReactNode;
}): React.JSX.Element {
  const usage = useStudioUsage(classes, opens);
  const held = useReleasedOnLeave(useHeldSiteStyle());
  // The server refuses a change to the site style without this grant; the
  // panel shows the variables read-only rather than offering edits it would
  // refuse.
  const mayChange = useCan("update-site-style");
  const headerSlot = useDesignHeaderSlot();
  /*
   * What the CANVAS resolves, which is what the studio has to show and edit.
   *
   * `resolveSiteTokens` layers the engine's own defaults — `color.primary`,
   * `color.text`, `space.4` and the rest — under whatever the site states, and
   * the renderer compiles with it. Without that step here, the studio reports
   * every category empty on a site that states no tokens of its own, while the
   * page it is previewing is actively using them and the colour picker beside
   * it offers them. They could then be neither seen nor overridden: adding a
   * token and renaming it to a default's label does not reach one, because the
   * rename freezes the new token's own identity.
   *
   * The baseline for the override is resolved for the same reason. Storing what
   * differs from the CONFIG alone would write every engine default into the
   * database on the first edit — the same fault as saving the merged set, one
   * tier further down.
   */
  const supplied = code?.tokens;
  const baseline = resolveSiteTokens(supplied);
  const preview = useTokenPreview(baseline);
  /*
   * What the studio edits from is the read WITHOUT its own preview. The
   * canvas's read draws a value being typed over what is stored, and edited
   * from that read, the first edit would find its typed value stored already:
   * the field would write nothing when left, and the end of the preview would
   * take the value back unsaved.
   */
  const editable = editableTokens(preview.underneath(merged));
  const { edits, shownNow, issue, notice, commit, commitNow, cleanUp } =
    useTokenCommits(baseline, editable, code);

  /*
   * The set as it is at the moment an import needs it, rather than the one
   * the panel last rendered with. `shown` is written before React is told
   * anything, so it answers for an edit the panel has not been re-rendered
   * with yet.
   */
  const currentTokens = (): SiteTokenSet | undefined =>
    withReadPrefix(shownNow(), editable);
  const header = useVariablesHeader({
    onChange: commit,
    storeTokensNow: commitNow,
    // An import's writes, stored one after another, are one Undo.
    oneStep: useOneStyleStep(),
    currentTokens,
    readOnly: !mayChange,
    // An import bringing its own spacing offers to remove the starter's,
    // while nothing uses them: counted, or on the page open now.
    starter: starterForImport(usage.props.usage, importing.openPage, {
      currentTokens,
      classes,
    }),
    ...useTransferInputs({ classes, ...withoutPage(importing), mode }),
  });
  // Memoised, so a set whose prefix was replaced is the same object until
  // the edits or the read change, as `edits ?? editable` was.
  const shown = useMemo(
    () => withReadPrefix(edits, editable),
    [edits, editable]
  );
  useReportVariableMatches(shown);
  // Where a colour the clean-up kept is used, to name it.
  const uses = usage.props.usage?.uses;
  const studio: TokensPanelProps = {
    tokens: shown,
    supplied: baseline,
    ...fluidRangeFromCode(code, shown),
    issue,
    ...optionalNotice(notice),
    absence: absenceOf(pending),
    readOnly: !mayChange,
    onChange: commit,
    onPreview: preview.draw,
    onActivity: held.extend,
    onSettle: () => void held.release(),
    currentTokens,
    header,
    ...usage.props,
    ...cleanUpOffered(mayChange, uses, held.release, cleanUp),
    // A new site's starter spacing and radius, for a site that has none.
    starter: STARTER_DESIGN_VALUES,
  };

  return (
    <VariablesStudio.Provider value={studio}>
      <InHeaderSlot slot={headerSlot}>{header.controls}</InHeaderSlot>
      {/* "Publish design changes", under the title, whichever tab is open. */}
      <PublishDesignChangesInHeader defaults={code} />
      {/* The import preview and "What wasn't exported": dialogs over the
          editor, so they take no room above the tab. An export or import says
          what it did in a toast. */}
      {header.overlays}
      <SharedStyleToOpen.Provider value={usage.toOpen}>
        {/* Every tab's Fluid editors, a text style's among them: none
            changes a range the site's code locks. */}
        <FluidRangeLocked.Provider value={codeLocks(code, "fluidRange")}>
          {children}
        </FluidRangeLocked.Provider>
      </SharedStyleToOpen.Provider>
    </VariablesStudio.Provider>
  );
}

/**
 * What the ⋯ menu's export and import carry beyond the variables: the
 * site's classes as they are when one is asked for (their text styles are
 * exported and matched on import), the class writer an import's text styles
 * are stored through, the Google Fonts catalogue a missing font is added
 * from, unless the host turned it off, and the site's breakpoints, which an
 * import's text styles are matched with. The catalogue is read through the
 * site-style client, so the fonts panel stays unloaded until it is drawn.
 */
function useTransferInputs({
  classes,
  onEditClasses,
  breakpoints,
  mode,
}: {
  classes: readonly NamedClass[] | undefined;
  onEditClasses?: EditClasses;
  breakpoints?: BreakpointSet;
  /** The host's mode, which the header's swatches show where it is given. */
  mode: TokenMode | undefined;
}): Pick<
  Parameters<typeof useVariablesHeader>[0],
  "currentClasses" | "onEditClasses" | "catalogue" | "breakpoints" | "mode"
> {
  const latest = useRef(classes);
  useEffect(() => {
    latest.current = classes;
  }, [classes]);
  const catalogue = useFontCatalogueClient();
  const off = usePluginClientConfig(PLUGIN_SOURCE)?.fontCatalogue === false;
  return {
    currentClasses: () => latest.current,
    ...(onEditClasses === undefined ? {} : { onEditClasses }),
    ...(off ? {} : { catalogue }),
    ...(breakpoints === undefined ? {} : { breakpoints }),
    ...(mode === undefined ? {} : { mode }),
  };
}

/**
 * The set the studio shows and edits, resolved as the canvas resolves it (see
 * {@link TokensStudio}), or `undefined` while the site style is unread. Its
 * overrides are stored against the code tier, resolved the same way.
 */
function editableTokens(
  merged: SiteTokenSet | undefined
): SiteTokenSet | undefined {
  return merged === undefined ? undefined : resolveSiteTokens(merged);
}

/**
 * A variable's value drawn on the canvas while it is typed or picked, before
 * its edit ends: through the editor's held-value preview, which draws over
 * the stored read and stores nothing. The edit is written once, when it ends,
 * by the commit every edit goes through.
 *
 * An edit ending with nothing to write takes its drawing back, and draws
 * again what was drawn before it began: an earlier edit still waiting for its
 * write, the same value, so that write's answer still finds it. Marked stored
 * as well, so a value whose write had already answered gives way once the
 * read moves on, rather than standing over the read for good. The panel ends
 * a preview before the edit's commit, so this never draws over that commit.
 *
 * The preview reaches the canvas alone. `underneath` answers the read the
 * studio edits from as it stood before the preview began, for as long as the
 * preview is drawn: the read the studio is handed is the canvas's, with the
 * preview over it.
 */
function useTokenPreview(baseline: SiteTokenSet): {
  draw: (next: SiteTokenSet | null) => void;
  underneath: (merged: SiteTokenSet | undefined) => SiteTokenSet | undefined;
} {
  const history = useContext(SiteStyleHistoryContext);
  const drawn = useContext(SiteStylePreviewContext);
  const drawnNow = useRef(drawn);
  drawnNow.current = drawn;
  // What this preview draws, and what was drawn before it began.
  const under = useRef<{ shown: unknown; before: unknown } | null>(null);
  // The read as it was last seen with no preview of the studio's over it.
  const readBefore = useRef<SiteTokenSet | undefined>(undefined);
  const underneath = (
    merged: SiteTokenSet | undefined
  ): SiteTokenSet | undefined => {
    if (under.current !== null) return readBefore.current;
    readBefore.current = merged;
    return merged;
  };
  const draw = (next: SiteTokenSet | null): void => {
    const preview = history?.preview;
    if (preview === undefined) return;
    if (next !== null) {
      const shown = tokenOverrideOf(baseline, next);
      const before =
        under.current === null
          ? drawnNow.current.get("tokens")
          : under.current.before;
      under.current = { shown, before };
      preview("tokens", shown, "held");
      return;
    }
    const ended = under.current;
    under.current = null;
    if (ended === null) return;
    preview("tokens", ended.shown, "dropped");
    if (ended.before !== undefined) {
      preview("tokens", ended.before, "held");
      preview("tokens", ended.before, "stored");
    }
  };
  return { draw, underneath };
}

/** The panel's conflict notice, as an optional prop: present only when said. */
function optionalNotice(
  notice: TokensPanelProps["notice"]
): Pick<TokensPanelProps, "notice"> {
  return notice === undefined ? {} : { notice };
}

/** `children` drawn into the Design header's slot, once the header has one. */
function InHeaderSlot({
  slot,
  children,
}: {
  slot: Element | null;
  children: React.ReactNode;
}): React.JSX.Element | null {
  return slot === null ? null : createPortal(children, slot);
}

/**
 * The studio's own copy of the variables, with the site's CSS variable prefix
 * as the site style was last read. The prefix is changed in Settings, never in
 * Design, so a copy made before a change must not keep the old one: every
 * code name would read it, a colour picked into a shadow would be written
 * under it, and the next save would carry it back.
 */
function withReadPrefix(
  edits: SiteTokenSet | null,
  read: SiteTokenSet | undefined
): SiteTokenSet | undefined {
  if (edits === null) return read;
  if (edits.prefix === read?.prefix) return edits;
  const { prefix: _kept, ...rest } = edits;
  return read?.prefix === undefined ? rest : { ...rest, prefix: read.prefix };
}

/** A token save stored whole, and one that stored nothing. */
const ALL_STORED: VariablesStored = { stored: "all" };
const NONE_STORED: VariablesStored = { stored: "none" };

/**
 * The studio's edits: what it shows, what the last save said, and the commit
 * every edit goes through.
 *
 * The studio's own latest set is the authority while it is open.
 * `useSiteStyle` answers from a query refetched only after a save lands, so
 * two edits made before that — two blurs, two removals, a double Add — would
 * both compose against the SAME snapshot and the second would overwrite the
 * first. Nothing would report it: the mutation serialises the payloads and
 * neither fails. Composing against this means every edit builds on the last.
 */
function useTokenCommits(
  baseline: SiteTokenSet,
  /** The set shown before any edit: what the first edit is made from. */
  editable: SiteTokenSet | undefined,
  /**
   * The site's code tier, which a stored merge is shown over, with the
   * settings it locks, so a stored copy is read as the canvas reads it.
   */
  code: Pick<SiteStyleData, "tokens" | "locked"> | undefined
): {
  edits: SiteTokenSet | null;
  shownNow: () => SiteTokenSet | null;
  issue: string | undefined;
  /** What the last save met of someone else's, with the way to read again. */
  notice: TokensPanelProps["notice"];
  commit: (next: SiteTokenSet) => void;
  /**
   * An edit saved at once rather than at the author's pause, answering what
   * of it was stored, its retry of a part refused included: what an import's
   * text styles are stored after.
   */
  commitNow: (next: SiteTokenSet) => Promise<VariablesStored>;
  /** "Clean up unused…": see {@link useCleanUp}. */
  cleanUp: CleanUpThrough;
} {
  const { save, reread, changeThrough } = useSaveSiteStyle();
  const [edits, show, shownNow] = useShown<SiteTokenSet | null>(null);
  const [issue, setIssue] = useState<string | undefined>(undefined);
  /*
   * The words for a save that was stored but met someone else's change to
   * the same variables. Cleared by the next edit and by Reload.
   */
  const [conflict, setConflict] = useState<string | undefined>(undefined);
  /*
   * The last set a save is KNOWN to have stored, and what a refused edit falls
   * back to — not "whatever was on screen before it", which after an earlier
   * refusal is itself a value the site never accepted.
   */
  const persisted = useRef<SiteTokenSet | null>(null);
  /* The most recent edit handed to a save, and the one question both branches
   * of an answer ask: is this still about what the author is looking at? */
  const latest = useRef<SiteTokenSet | null>(null);

  const commit = (next: SiteTokenSet): void => {
    /*
     * What this edit was made from, taken before it is shown: the set on
     * screen, as the stored tier holds it. The save is merged onto the
     * section as stored now from this base, so a token someone else saved
     * meanwhile is kept rather than dropped by a copy that never saw it.
     */
    const shownBefore = shownNow() ?? editable;
    show(next);
    setIssue(undefined);
    setConflict(undefined);
    void send(next, shownBefore, { hold: true, keepIssue: false });
  };

  const commitNow = (next: SiteTokenSet): Promise<VariablesStored> => {
    // As `commit`, written without waiting for the author's pause.
    const shownBefore = shownNow() ?? editable;
    show(next);
    setIssue(undefined);
    setConflict(undefined);
    return send(next, shownBefore, { hold: false, keepIssue: false });
  };

  /*
   * Saves a set shown, and settles its answer. A refusal of the latest edit
   * takes back only the variables refused: the rest of the edit is shown
   * and saved again at once, and the reason stays said while it is. Answers
   * what was stored once that retry is answered too, so an import can say
   * "some" rather than "nothing" for a save the site took in part.
   */
  const send = (
    next: SiteTokenSet,
    from: SiteTokenSet | undefined,
    how: { hold: boolean; keepIssue: boolean }
  ): Promise<VariablesStored> => {
    latest.current = next;
    const base =
      from === undefined ? undefined : tokenOverrideOf(baseline, from);
    /*
     * Only what DIFFERS from the site's own defaults. `merged` is what the
     * canvas compiles, so saving it whole would copy every config token into
     * the database on the first edit and mask the site's code from then on.
     */
    const sent = tokenOverrideOf(baseline, next);
    return save("tokens", sent, {
      hold: how.hold,
      ...(base === undefined ? {} : { base }),
    }).then(result => {
      const kept =
        result.saved || latest.current !== next
          ? undefined
          : // Judged against what is known stored: the last set a save
            // stored, or the set as loaded before any save here.
            partlyKept(next, persisted.current ?? editable ?? null);
      if (kept !== undefined) {
        show(kept);
        // Said as any refusal of the latest edit is said.
        const said = tokenSaveOutcome(
          false,
          result.issues,
          next,
          next,
          persisted.current
        ).issue;
        setIssue(said ?? undefined);
        // Refused in part: what was asked for wasn't stored as asked, and
        // the rest is stored only if its retry is.
        return send(kept, persisted.current ?? undefined, {
          hold: false,
          keepIssue: true,
        }).then(
          (retried): VariablesStored =>
            retried.stored === "none"
              ? NONE_STORED
              : { stored: "part", why: said ?? undefined }
        );
      }
      settleTokenSave(
        result,
        next,
        { latest, persisted },
        show,
        // A save of what a refusal kept leaves the refusal's reason said.
        how.keepIssue
          ? (issue: string | undefined) => {
              if (issue !== undefined) setIssue(issue);
            }
          : setIssue
      );
      adoptMergedTokens(result, sent, next, code, { latest, persisted }, show);
      // Said whichever edit it answers: a true conflict is never silent.
      const words = result.saved
        ? conflictWords("tokens", result.conflicts)
        : undefined;
      if (words !== undefined) setConflict(words);
      return result.saved ? ALL_STORED : NONE_STORED;
    });
  };
  /*
   * Reload: the studio's own copy is dropped, so it shows the read again,
   * and the read is asked for again, carrying both changes as stored.
   */
  const reload = (): void => {
    setConflict(undefined);
    latest.current = null;
    persisted.current = null;
    show(null);
    reread();
  };
  const notice =
    conflict === undefined ? undefined : { text: conflict, onReload: reload };
  const cleanUp = useCleanUp(changeThrough, reread, () => {
    const before = latest.current;
    return stored => {
      // An edit made while the route ran is saved after it, onto what the
      // route left, and its own answer says what is shown: never this.
      if (latest.current !== before) return;
      // What the server holds once the route has written, as the studio
      // shows and knows it stored: not its own older copy, less what went.
      const adopted = tokensFromStored(code, stored);
      latest.current = adopted;
      persisted.current = adopted;
      show(adopted);
    };
  });
  return { edits, shownNow, issue, notice, commit, commitNow, cleanUp };
}

/**
 * "Clean up unused…" for the panel, where the author may change Design and
 * the where-used read is in hand: made once what is held for the author's
 * pause is written, so the route judges the section as they left it.
 */
function cleanUpOffered(
  mayChange: boolean,
  uses: Parameters<typeof cleanUpUnused>[1] | undefined,
  release: () => Promise<void>,
  cleanUp: CleanUpThrough
): Pick<TokensPanelProps, "onCleanUp"> {
  if (!mayChange || uses === undefined) return {};
  return {
    onCleanUp: async ids => {
      await release();
      return cleanUp(ids, uses);
    },
  };
}

/** The studio's clean-up, handed the where-used read that names a kept one. */
type CleanUpThrough = (
  ids: readonly string[],
  uses: Parameters<typeof cleanUpUnused>[1]
) => Promise<CleanUpResult>;

/**
 * "Clean up unused…": the colours removed through the clean-up route, which
 * judges each on its own, as one step of the editor's history whose halves
 * are the server's own: the section as its last removal wrote it, and that
 * with what each removal took put back. Where any went, and the author
 * made no edit while it ran, the studio shows the section the server
 * answered at once; the site style is read again whatever came of it.
 */
function useCleanUp(
  changeThrough: ReturnType<typeof useSaveSiteStyle>["changeThrough"],
  reread: () => void,
  /** Called as the clean-up starts; what it hands back takes the answer. */
  begin: () => (stored: unknown) => void
): CleanUpThrough {
  return async (ids, uses) => {
    const adopt = begin();
    let answer: Awaited<ReturnType<typeof cleanUpUnused>> | undefined;
    await changeThrough("tokens", async () => {
      answer = await cleanUpUnused(ids, uses);
      return answer.halves;
    });
    if (answer?.halves !== undefined) adopt(answer.halves.after);
    reread();
    return answer?.result ?? NOT_ASKED;
  };
}

/** The answer of a clean-up the history never ran. */
const NOT_ASKED: CleanUpResult = {
  kind: "refused",
  reason: "The colors could not be removed. Try again.",
};

/**
 * What the Variables tab is handed of usage: the variable routes, with the
 * way to a shared style using one, and the site's shared styles; and the
 * style the Shared styles tab is to open.
 */
function useStudioUsage(
  classes: readonly NamedClass[] | undefined,
  opens: StyleOpeners | undefined
): {
  props: Pick<TokensPanelProps, "usage" | "classes">;
  toOpen: StyleToOpen;
} {
  const opening = useSharedStyleOpening(opens?.sharedStyles);
  const usage = useVariablesClient(opening.open, useSteady(opens?.look));
  return {
    props: { usage, ...(classes === undefined ? {} : { classes }) },
    toOpen: opening.toOpen,
  };
}

/**
 * The shared style the Shared styles tab opens as it mounts, and taking it,
 * so a later visit to the tab opens none.
 */
interface StyleToOpen {
  readonly id: string | undefined;
  readonly taken: () => void;
}

/** No style to open, outside a studio. */
const NO_STYLE_TO_OPEN: StyleToOpen = { id: undefined, taken: () => {} };

/**
 * The style the Variables tab sent the author to, held by the studio, which
 * surrounds every tab: the Variables tab sets it and the Shared styles tab,
 * mounted when it is shown, takes it.
 */
const SharedStyleToOpen = createContext<StyleToOpen>(NO_STYLE_TO_OPEN);

/**
 * Where the Variables tab sends an author to a style using a variable: the
 * Shared styles tab for a shared style, and the inspector's look editor for
 * a block look, which the Shared styles tab does not list.
 */
export interface StyleOpeners {
  /** Show the Design panel's Shared styles tab. */
  readonly sharedStyles?: () => void;
  /** Edit a block look in the inspector. */
  readonly look?: (look: { id: string; blockType: string }) => void;
}

/**
 * The latest of a host's callbacks behind one identity, so a host handing a
 * new function each render does not change the Variables tab's access, by
 * which its reads are keyed; nothing when the host hands none.
 */
function useSteady<A>(
  callback: ((arg: A) => void) | undefined
): ((arg: A) => void) | undefined {
  const latest = useRef(callback);
  latest.current = callback;
  const given = callback !== undefined;
  return useMemo(
    () => (given ? (arg: A) => latest.current?.(arg) : undefined),
    [given]
  );
}

/**
 * Opening a shared style from the Variables tab: the style held, then the
 * Shared styles tab shown. Nothing to open without a way to show that tab.
 */
function useSharedStyleOpening(onShowSharedStyles: (() => void) | undefined): {
  open: ((classId: string) => void) | undefined;
  toOpen: StyleToOpen;
} {
  const [id, setId] = useState<string | undefined>(undefined);
  // The style held, then the tab shown, through the latest way to the tab.
  const open = useSteady(
    onShowSharedStyles === undefined
      ? undefined
      : (classId: string) => {
          setId(classId);
          onShowSharedStyles();
        }
  );
  const taken = useCallback(() => setId(undefined), []);
  const toOpen = useMemo(() => ({ id, taken }), [id, taken]);
  return { open, toOpen };
}

/**
 * What a refused edit keeps once only its refused variables are taken back,
 * or nothing when that is everything, and the set stored before stands.
 */
function partlyKept(
  refused: SiteTokenSet,
  persisted: SiteTokenSet | null
): SiteTokenSet | undefined {
  const kept = tokensKeptAfterRefusal(refused, persisted);
  return kept === null || kept === persisted ? undefined : kept;
}

/**
 * What a token save's answer does to the studio: the set it shows, the line
 * it says, and the last set known to be stored. `tokenSaveOutcome` decides;
 * this applies.
 */
function settleTokenSave(
  result: { saved: boolean; issues: Readonly<Record<string, string>> },
  next: SiteTokenSet,
  refs: {
    readonly latest: { current: SiteTokenSet | null };
    readonly persisted: { current: SiteTokenSet | null };
  },
  show: (tokens: SiteTokenSet | null) => void,
  setIssue: (issue: string | undefined) => void
): void {
  const outcome = tokenSaveOutcome(
    result.saved,
    result.issues,
    next,
    refs.latest.current,
    refs.persisted.current
  );
  if (result.saved) refs.persisted.current = next;
  if (outcome.tokens !== undefined) show(outcome.tokens);
  if (outcome.issue !== undefined) setIssue(outcome.issue ?? undefined);
}

/**
 * After a save merged onto a newer stored copy, the studio shows what was
 * stored: the author's edit with what someone else saved kept, so their
 * change appears and the next edit builds on it. Only for the latest edit,
 * and only where the merge stored something other than what was sent.
 */
function adoptMergedTokens(
  result: { readonly saved: boolean; readonly stored?: unknown },
  sent: SiteTokenSet,
  next: SiteTokenSet,
  code: Pick<SiteStyleData, "tokens" | "locked"> | undefined,
  refs: {
    readonly latest: { current: SiteTokenSet | null };
    readonly persisted: { current: SiteTokenSet | null };
  },
  show: (tokens: SiteTokenSet | null) => void
): void {
  if (!result.saved || result.stored === undefined) return;
  if (refs.latest.current !== next || sameStoredValue(result.stored, sent)) {
    return;
  }
  const adopted = tokensFromStored(code, result.stored);
  refs.latest.current = adopted;
  refs.persisted.current = adopted;
  show(adopted);
}

/**
 * A stored token section as the studio shows it: read as the editor reads
 * the document, over the site's code and the engine's defaults.
 */
function tokensFromStored(
  code: Pick<SiteStyleData, "tokens" | "locked"> | undefined,
  stored: unknown
): SiteTokenSet {
  // The code tier whole, its locks included: a locked setting reads as the
  // code's here as on the canvas.
  return resolveSiteTokens(
    resolveSiteStyle(code, readSiteStyleRecord({ tokens: stored })).tokens
  );
}

/**
 * The held site-style writes, written when the panel goes away: whatever an
 * edit left waiting is stored, an import made from another tab included.
 */
function useReleasedOnLeave<H extends { release: () => Promise<void> }>(
  held: H
): H {
  const release = useRef(held.release);
  release.current = held.release;
  useEffect(() => () => void release.current(), []);
  return held;
}

/** Why the studio has no variables to show: a read in flight, or one that failed. */
function absenceOf(pending: boolean): "pending" | "failed" {
  return pending ? "pending" : "failed";
}

/** The tokens studio's state, for the Variables tab inside it. */
const VariablesStudio = createContext<TokensPanelProps | null>(null);

/**
 * The studio's state, for a tab drawn inside its frame that edits the same
 * variables: `null` outside one.
 */
export function useVariablesStudio(): TokensPanelProps | null {
  return useContext(VariablesStudio);
}

/** The Variables tab: the studio's variables, in the panel its frame holds. */
export function VariablesTab({
  tab,
  usedOnPage,
}: {
  /** The Design tab this is: its groups are the ones listed. */
  tab: Exclude<DesignTab, "styles">;
  /** The variables the open page uses, for "Used on this page". */
  usedOnPage?: ReadonlySet<string>;
}): React.JSX.Element | null {
  const studio = useContext(VariablesStudio);
  const { search, searchRef, folds } = useDesignBrowse();
  return studio === null ? null : (
    <TokensPanel
      {...studio}
      groups={DESIGN_TAB_GROUPS[tab]}
      search={search}
      searchRef={searchRef}
      {...(folds === undefined ? {} : { folds })}
      {...(usedOnPage === undefined ? {} : { usedOnPage })}
    />
  );
}

/** An import's inputs other than the open page. */
function withoutPage<T extends { readonly openPage?: OpenPage }>({
  openPage: _page,
  ...rest
}: T): Omit<T, "openPage"> {
  return rest;
}

/**
 * The starter values an import offers to remove, with how widely each is
 * used: counted by the routes, and on the page open now, where one is.
 */
function starterForImport(
  usage: TokensPanelProps["usage"],
  openPage: OpenPage | undefined,
  site: {
    /** The variables as they are at the moment the import reads them. */
    readonly currentTokens: () => SiteTokenSet | undefined;
    readonly classes: readonly NamedClass[] | undefined;
  }
) {
  return {
    values: STARTER_DESIGN_VALUES,
    usage,
    ...(openPage === undefined
      ? {}
      : {
          onPage: () =>
            usedOnPage(
              pagePartsOf(openPage),
              openPage.limits,
              site.currentTokens(),
              site.classes
            ),
        }),
  };
}

/** No components, for a region that reaches none. */
const NO_COMPONENTS: ComponentLookup = new Map();

/** The page open in the editor, as it is now, unsaved edits included. */
export interface OpenPage {
  readonly document: BlockDocument;
  readonly components: ComponentLookup;
  /** The header and footer drawn around the page, each with its components. */
  readonly regions: readonly {
    readonly document: BlockDocument;
    readonly definitions?: ComponentLookup;
  }[];
  readonly limits: DocumentLimits;
}

/** Each document the open page draws, with the components it reaches. */
function pagePartsOf(page: OpenPage): PageDocument[] {
  return [
    { document: page.document, components: page.components },
    ...page.regions.map(region => ({
      document: region.document,
      components: region.definitions ?? NO_COMPONENTS,
    })),
  ];
}

/**
 * A Variables tab with what the open page and the components it places use,
 * read from the editor's document so it follows an edit before any save:
 * the Colours tab's "Used on this page", and the Spacing tab's built-in
 * values listed only while used.
 */
export function PageVariablesTab({
  tab,
  page,
}: {
  tab: "colours" | "spacing";
  page: OpenPage;
}): React.JSX.Element | null {
  const studio = useContext(VariablesStudio);
  const tokens = studio?.tokens;
  const classes = studio?.classes;
  const { document, components, regions, limits } = page;
  const used = useMemo(
    () =>
      usedOnPage(
        pagePartsOf({ document, components, regions, limits }),
        limits,
        tokens,
        classes
      ),
    [document, components, regions, limits, tokens, classes]
  );
  return <VariablesTab tab={tab} usedOnPage={used} />;
}

/**
 * How many variables the panel's search matches in each tab, reported to
 * the panel for the counts beside its tab names, whichever tab is open: the
 * studio holds the variables for all of them.
 */
function useReportVariableMatches(tokens: SiteTokenSet | undefined): void {
  const { search, reportMatches } = useDesignBrowse();
  const matches = useMemo(
    () => variableMatchesByTab(tokens, search),
    [tokens, search]
  );
  useEffect(() => {
    reportMatches(matches);
  }, [matches, reportMatches]);
}

/**
 * The style the tab opens as it mounts, sent from the Variables tab, read
 * once and then taken from the studio, so the tab chosen again later opens
 * on its list.
 *
 * The Design search is cleared for the trip: kept from the tab the author
 * came from, it matched the variable, and could hide the style they were
 * sent to.
 */
export function useStyleToOpen(): string | undefined {
  const toOpen = useContext(SharedStyleToOpen);
  const [initial] = useState(toOpen.id);
  const { taken } = toOpen;
  const { setSearch } = useDesignBrowse();
  useEffect(() => {
    if (initial === undefined) return;
    setSearch("");
    taken();
  }, [initial, taken, setSearch]);
  return initial;
}
