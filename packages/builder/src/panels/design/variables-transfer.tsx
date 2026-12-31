/**
 * The Design panel's ⋯ menu ("More design actions"): bringing variables in
 * from design-token files, taking them out, and copying them as CSS.
 *
 * The menu sits in the Design panel's header. Importing opens the system's
 * file chooser through a hidden file input, so the visible control is a menu
 * item like every other and the keyboard reaches it the same way. Nothing is
 * applied until the author has seen what the files would change and confirmed
 * it, settling each conflict as they go. A message about values an import
 * refused stays until the author dismisses it, since it names what did not
 * arrive.
 *
 * An import carries more than the variables: the file's text styles, its
 * Site text rows, colour order, fluid range and built-in colours setting,
 * each listed in the preview and stored through the host's own writers (the
 * text styles through its one class writer). The fonts the file uses that
 * the site has no file for are listed too, with "Add from Google Fonts" for
 * a font the catalogue has.
 *
 * Exports write files straight away: the design token file (with a theme file
 * beside it when there are dark values), or one file per mode for Figma. A
 * short toast says what was written; what the files did not carry is one
 * click away, in "What wasn't exported", rather than in a box that stays.
 * "Copy CSS variables" puts the site's variable blocks on the clipboard.
 *
 * @module variables-transfer
 */
import {
  resolveTokenPrefix,
  sameJsonValue,
  tokenDisplayLabel,
  type BreakpointSet,
  type NamedClass,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  toast,
  TooltipProvider,
} from "@nextlyhq/ui";
import { Ellipsis } from "lucide-react";
import * as React from "react";

import {
  DESIGN_ACTION_WORDS as WORDS,
  EDITOR_WORDS,
  STYLE_GUIDE_WORDS,
} from "../../glossary/editor-words";
import { VARIABLE_WORDS } from "../../glossary/words";
import { ChromeTooltip } from "../../shared/chrome-tooltip";
import { useStyleGuide } from "../../style-guide/style-guide-state";
import type {
  ClassListEdit,
  EditClasses,
} from "../../styles/block-style-actions";
import { sharedStyleName } from "../../styles/shared-style-library";

import { colourGroups } from "./colour-groups";
import { FontChoicesContext, type FontChoices } from "./font-family-field";
import { useDarkRemoval } from "./import-dark-values";
import {
  PasteColoursItem,
  usePasteColours,
  type ColoursShared,
} from "./paste-colours";
import {
  StarterRemovalOffer,
  applyWithoutStarters,
  offersStarterRemoval,
  planWithoutStarters,
  type StarterValuesSource,
} from "./starter-values";
import {
  applyImport,
  exportDtcgWithTheme,
  exportForFigma,
  planImport,
  variableCss,
  type ConflictChoice,
  type ExportGap,
  type ExportResult,
  type ImportPlan,
} from "./tokens-transfer";
import { siteDataLines, type ImportContext } from "./tokens-transfer-extras";
import {
  ImportColours,
  ImportNotice,
  useImportColours,
} from "./variables-transfer-colours";
import { MissingFonts, type ImportCatalogue } from "./variables-transfer-fonts";

type ReadyPlan = Extract<ImportPlan, { ok: true }>;

/** What an import said: a headline, and each value it names. */
interface Notice {
  readonly head: string;
  readonly lines: readonly string[];
}

/** One of the menu's exports: what it makes, and how its toast names it. */
interface ExportKind {
  make: (
    set: SiteTokenSet,
    classes: readonly NamedClass[]
  ) => readonly ExportResult[];
  /** The toast's opening words, before the files it names. */
  done: string;
  /** How the files' labels are joined in the toast. */
  join: string;
  /** Where the list of what was not exported says it comes from. */
  from: string;
}

const DTCG_EXPORT: ExportKind = {
  make: exportDtcgWithTheme,
  done: VARIABLE_WORDS.exported,
  // "variables, and dark values in a theme file": the second is a phrase
  // of its own, so a comma keeps the two apart.
  join: ", and ",
  from: "From the variables files. A value kept for Nextly only is in the file as Nextly data: Nextly reads it back, and other design tools skip it.",
};

const FIGMA_EXPORT: ExportKind = {
  make: exportForFigma,
  done: "Exported for Figma",
  join: " and ",
  from: "From the Figma files.",
};

/** What "What wasn't exported" lists, and which export it is about. */
interface NotExported {
  gaps: readonly ExportGap[];
  from: string;
}

/** How long an export's toast stays when it offers its list: time to reach it. */
const WITH_LIST_MS = 10_000;

export interface VariablesTransfer {
  /** The header's ⋯ menu, with its hidden file input. */
  menu: React.JSX.Element;
  /**
   * The import preview and the list of what an export left out. Both are
   * dialogs drawn over the editor, so where a host mounts this draws nothing.
   */
  overlays: React.JSX.Element;
  /** The group last opened, and Paste colors, shared with the Colours tab. */
  colours: ColoursShared;
}

/**
 * What a host's variables write made at once stored: all of it, some of it
 * (the site refused some variables and the host stored the rest), with the
 * reason the rest was refused, or none of it.
 */
export type VariablesStored =
  | { readonly stored: "all" }
  | { readonly stored: "part"; readonly why?: string | undefined }
  | { readonly stored: "none" };

/**
 * A host's answer as a {@link VariablesStored}: a host answering a boolean
 * says all or nothing.
 */
function asStored(answer: boolean | VariablesStored): VariablesStored {
  if (answer === true) return { stored: "all" };
  if (answer === false) return { stored: "none" };
  return answer;
}

/** Runs one of several writes that are one step of the host's history. */
type WithinOneStep = <T>(write: () => T) => T;

/** Each write as the step its host makes of it. */
const apart: WithinOneStep = write => write();

/**
 * The transfer controls and their state.
 *
 * `currentTokens` is asked at the moment a set is needed rather than captured,
 * because reading files is asynchronous and an author can edit a variable
 * while it runs; merging into an earlier set would undo that edit.
 */
export function useVariablesTransfer({
  onChange,
  currentTokens,
  readOnly,
  currentClasses,
  onEditClasses,
  storeTokensNow,
  oneStep,
  catalogue,
  breakpoints,
  starter,
}: {
  onChange: (tokens: SiteTokenSet) => void;
  currentTokens: () => SiteTokenSet | undefined;
  readOnly: boolean;
  /**
   * The site's classes as they are now, whose text styles an export writes
   * and an import is matched with. Absent: none are exported or imported.
   */
  currentClasses?: () => readonly NamedClass[] | undefined;
  /** The host's one class writer, which an import's text styles are stored through. */
  onEditClasses?: EditClasses;
  /**
   * The host's variables write made at once rather than at the author's
   * pause, answering what it stored: `true` or `false` for all or none, or a
   * {@link VariablesStored} where the host can say it stored only some. An
   * import's text styles name its variables, and the site refuses a text
   * style naming a variable it doesn't hold yet, so those are stored first
   * through this. Absent, like `onEditClasses`: an import brings in no text
   * styles.
   */
  storeTokensNow?: (tokens: SiteTokenSet) => Promise<boolean | VariablesStored>;
  /**
   * Begins one step of the host's history: every write run through what it
   * answers is taken back by one Undo. An import stores several, one after
   * another, and is one change to the author. Absent: each write is the step
   * its host makes of it.
   */
  oneStep?: () => WithinOneStep;
  /** The Google Fonts catalogue, which a missing font is added from. */
  catalogue?: ImportCatalogue;
  /**
   * The site's breakpoints, once read: a file's text style values for one
   * the site lacks are left out of an import, and the preview says so.
   */
  breakpoints?: BreakpointSet;
  /**
   * The host's starter spacing and radius, which an import bringing its own
   * offers to remove while they are unchanged and unused. Absent: not
   * offered.
   */
  starter?: StarterValuesSource;
}): VariablesTransfer {
  // The site's fonts, from the host's Design frame: a font the file names
  // and none of these provide is listed as missing.
  const fonts = React.useContext(FontChoicesContext);
  // The plan shown in the preview, with the site's color groups when it
  // was read, which the preview offers for colors without a group.
  const [plan, setPlan] = React.useState<{
    plan: ReadyPlan;
    groups: readonly string[];
    /**
     * The plan without the starter values, where the preview offers to
     * remove them: shown and applied while the offer is ticked.
     */
    without?: ReadyPlan;
  } | null>(null);
  // What the last import said, kept in the panel until the author dismisses
  // it or starts the next import.
  const [notice, setNotice] = React.useState<Notice | null>(null);
  const [notExported, setNotExported] = React.useState<NotExported | null>(
    null
  );
  const input = React.useRef<HTMLInputElement>(null);
  // Where focus goes back to when the list closes: the toast that opened it
  // has gone by then.
  const trigger = React.useRef<HTMLButtonElement>(null);
  // The callbacks as they are now, published at commit, for reads that
  // outlive the render that started them.
  const latest = React.useRef({
    onChange,
    currentTokens,
    currentClasses,
    onEditClasses,
    storeTokensNow,
    oneStep,
    breakpoints,
    starter,
  });
  React.useLayoutEffect(() => {
    latest.current = {
      onChange,
      currentTokens,
      currentClasses,
      onEditClasses,
      storeTokensNow,
      oneStep,
      breakpoints,
      starter,
    };
  });
  // Which read is the current one: a later choice supersedes an earlier read
  // still in flight, and a read finishing after the panel has gone is ignored.
  const reads = React.useRef(0);
  React.useLayoutEffect(
    () => () => {
      reads.current = -1;
    },
    []
  );
  // The toast whose button opens the list. The list is this panel's state,
  // so when the panel goes the toast goes with it: left behind, its button
  // would open nothing, then or after the panel comes back.
  const listed = React.useRef<string | number | null>(null);
  React.useEffect(
    () => () => {
      if (listed.current !== null) toast.dismiss(listed.current);
    },
    []
  );

  const refuse = (headline: string, detail: readonly string[] = []): void => {
    setNotice({ head: headline, lines: detail });
  };

  const read = async (files: readonly File[]): Promise<void> => {
    // A new import: the last one's messages go.
    setNotice(null);
    const mine = reads.current + 1;
    reads.current = mine;
    let texts: { name: string; text: string }[];
    try {
      texts = await Promise.all(
        files.map(async file => ({ name: file.name, text: await file.text() }))
      );
    } catch {
      if (mine === reads.current) {
        refuse(
          "Those files could not be read. They may have been moved or renamed since you chose them."
        );
      }
      return;
    }
    if (mine !== reads.current) return;
    const into = latest.current.currentTokens();
    if (into === undefined) {
      refuse("This site's variables are not loaded, so nothing was imported.");
      return;
    }
    const planned = planImport(
      texts,
      into,
      importContext(latest.current, fonts)
    );
    if (!planned.ok) {
      refuse(planned.error, planned.skipped);
      return;
    }
    const without = await offeredWithoutStarters(
      planned,
      into,
      latest.current.starter,
      bare => planImport(texts, bare, importContext(latest.current, fonts))
    );
    if (mine !== reads.current) return;
    setPlan({
      plan: planned,
      groups: colourGroups(into).map(group => group.name),
      ...(without === undefined ? {} : { without }),
    });
  };

  const apply = (
    choices: ReadonlyMap<string, ConflictChoice>,
    ungroupedInto: string | undefined,
    ticked: { starters: boolean; taken: (ready: ReadyPlan) => ReadyPlan }
  ): void => {
    if (plan === null) return;
    setPlan(null);
    const into = latest.current.currentTokens();
    if (into === undefined) {
      refuse("This site's variables are not loaded, so nothing was imported.");
      return;
    }
    const options = ungroupedInto === undefined ? {} : { ungroupedInto };
    const { starter } = latest.current;
    // Ticked in the preview: the starter values go with the same change,
    // and `taken` leaves out the dark values a changed color would keep.
    const result =
      ticked.starters && plan.without !== undefined && starter !== undefined
        ? applyWithoutStarters(
            ticked.taken(plan.without),
            into,
            choices,
            options,
            starter.values
          )
        : applyImport(ticked.taken(plan.plan), into, choices, options);
    if (!result.ok) {
      refuse(result.error, result.skipped);
      return;
    }
    // What the toast says once the import is stored: only what arrived.
    const done = (textStyles: number): void => {
      const imported = importedWords(result.imported, textStyles);
      toast(imported);
      if (result.skipped.length === 0) return;
      // Skipped in part: what did not arrive is named in the panel, and
      // stays named until the author has read it.
      const skipped = result.skipped.length;
      setNotice({
        head: `${imported} ${counted(skipped, "value was", "values were")} skipped:`,
        lines: result.skipped,
      });
    };
    const within = latest.current.oneStep?.() ?? apart;
    const write = (tokens: SiteTokenSet): void =>
      within(() => latest.current.onChange(tokens));
    const { onEditClasses: edit, storeTokensNow } = latest.current;
    if (storeTokensNow === undefined) {
      write(result.tokens);
      done(result.textStyles ?? 0);
      return;
    }
    const storeNow = (
      tokens: SiteTokenSet
    ): Promise<boolean | VariablesStored> =>
      within(() => storeTokensNow(tokens));
    if (result.classes === undefined || edit === undefined) {
      // No text styles to store after them, but the variables still go
      // through the write that answers what it stored, so a save the site
      // takes in part is said as that rather than counted as whole.
      void storeVariables(storeNow, result.tokens, refuse).then(stored => {
        if (stored) done(result.textStyles ?? 0);
      });
      return;
    }
    void importInSteps({
      variables: withSiteRowsOf(result.tokens, into, result.rows),
      classes: result.classes,
      // The rows laid over the variables as they are by then, so an edit
      // made meanwhile isn't lost.
      rows: () => withRows(latest.current.currentTokens() ?? into, result.rows),
      writers: {
        storeNow,
        edit: compose => within(() => edit(compose)),
        onChange: write,
      },
      refuse,
    }).then(stored => {
      // "nothing" was said by the step that stopped.
      if (stored !== "nothing") {
        done(stored === "all" ? (result.textStyles ?? 0) : 0);
      }
    });
  };

  const send = (kind: ExportKind): void => {
    const set = latest.current.currentTokens();
    if (set === undefined) {
      toast.error(
        "This site's variables are not loaded, so nothing was exported."
      );
      return;
    }
    const made = kind.make(set, latest.current.currentClasses?.() ?? []);
    const written = made.filter(file => file.text !== "");
    for (const file of written) download(file);
    const gaps = oncePerVariable(made.flatMap(file => file.gaps));
    const list =
      gaps.length === 0
        ? {}
        : {
            duration: WITH_LIST_MS,
            action: {
              label: WORDS.notExported,
              onClick: () => {
                // Focus back on the menu first. The toaster returns focus to
                // where it came from as focus leaves it, and would otherwise
                // do so after the list has taken it, out from under the list.
                trigger.current?.focus();
                setNotExported({ gaps, from: kind.from });
              },
            },
          };
    const shown =
      written.length === 0
        ? toast.error(
            set.tokens.length === 0
              ? "No file was written: this site has no variables to write."
              : "No file was written.",
            list
          )
        : // Each file named in words, so an author knows which file holds
          // what without opening it, and how many files to look for.
          toast(
            `${kind.done}: ${written.map(file => file.label).join(kind.join)} (${counted(
              written.length,
              "file",
              "files"
            )})`,
            list
          );
    listed.current = gaps.length === 0 ? null : shown;
  };

  const copy = (): void => {
    const set = latest.current.currentTokens();
    if (set === undefined) {
      toast.error(
        "This site's variables are not loaded, so nothing was copied."
      );
      return;
    }
    const { css, skipped } = variableCss(set);
    if (css === "") {
      toast.error("This site has no variables to copy.");
      return;
    }
    const named = `named ${resolveTokenPrefix(set.prefix).prefix}\u2026`;
    const said = set.tokens.some(token => token.values.dark !== undefined)
      ? `CSS variables copied: light and dark values, ${named}`
      : `CSS variables copied, ${named}`;
    const refused = (): void => {
      toast.error(
        "The CSS variables couldn't be copied: this browser didn't allow the copy."
      );
    };
    // The editor's own clipboard: a page may not be allowed to write to it.
    const clipboard: Clipboard | undefined =
      typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (clipboard === undefined) {
      refused();
      return;
    }
    void clipboard.writeText(css).then(() => {
      if (skipped.length === 0) {
        toast(said);
        return;
      }
      // Copied in part: what is missing is named, and stays named until the
      // author has read it, as an import refused in part is.
      sayUntilDismissed(
        "warning",
        `${said}. ${counted(skipped.length, "variable was", "variables were")} left out:`,
        skipped
      );
    }, refused);
  };

  const guide = useStyleGuide();
  // Paste colors, through the same write an import makes, and the group
  // last opened, which it, the import and the Colours tab's add start on.
  const paste = usePasteColours({
    currentTokens: () => latest.current.currentTokens(),
    // Its own step, whatever edit was still waiting to be stored before it.
    onChange: next => {
      const within = latest.current.oneStep?.() ?? apart;
      within(() => latest.current.onChange(next));
    },
    readOnly,
  });
  const menu = (
    <>
      <TooltipProvider delayDuration={300}>
        {/* Not modal: it opens the file chooser and the import preview from
            inside, and a modal menu would hide the rest of the editor from
            assistive technology while leaving it focusable. */}
        <DropdownMenu modal={false}>
          {/* The tooltip is the button's only visible name, as on every icon
              button beside the canvas; no browser tooltip. */}
          <ChromeTooltip content={WORDS.more}>
            <DropdownMenuTrigger asChild>
              <button
                ref={trigger}
                type="button"
                className="nx-vars__icon-button"
                aria-label={WORDS.more}
              >
                <Ellipsis aria-hidden="true" size={16} />
              </button>
            </DropdownMenuTrigger>
          </ChromeTooltip>
          <DropdownMenuContent align="end" className="nx-vars__menu">
            {readOnly ? null : (
              <>
                <DropdownMenuItem
                  onSelect={() => {
                    // A new import starts: the last one's messages go.
                    setNotice(null);
                    input.current?.click();
                  }}
                >
                  {VARIABLE_WORDS.import}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            {/* The format is drawn as a quieter hint, and said after the
                name: every word drawn is in the name, so someone who says
                what they see reaches the item. */}
            <DropdownMenuItem
              aria-label={`${VARIABLE_WORDS.export}, ${WORDS.exportTokensHint}`}
              className="nx-design-more__item"
              onSelect={() => send(DTCG_EXPORT)}
            >
              <span>{VARIABLE_WORDS.export}</span>
              <span className="nx-design-more__hint">
                {WORDS.exportTokensHint}
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => send(FIGMA_EXPORT)}>
              {WORDS.exportFigma}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={copy}>{WORDS.copyCss}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <PasteColoursItem colours={paste.shared} menuButton={trigger} />
            {/* The whole kit on the canvas, as Design's header opens it. */}
            <DropdownMenuItem
              data-style-guide-toggle=""
              // After the menu has given focus back to ⋯, so the guide
              // takes it, and gives it back there when it closes.
              onSelect={() => {
                const open = !guide.open;
                window.setTimeout(() => guide.setOpen(open), 0);
              }}
            >
              {STYLE_GUIDE_WORDS.title}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TooltipProvider>
      {readOnly ? null : (
        <input
          ref={input}
          type="file"
          multiple
          className="nx-sr-only"
          // Opened only from the menu's "Import design tokens…", so it is
          // kept out of the tab order and out of the accessibility tree: one
          // way to import, not a second bare file control beside the menu.
          tabIndex={-1}
          aria-hidden="true"
          aria-label="Choose variable files to import"
          accept=".json,.tokens,.tokens.json,application/json"
          onChange={event => {
            const files = [...(event.target.files ?? [])];
            // Cleared so choosing the same files again fires again.
            event.target.value = "";
            if (files.length > 0) void read(files);
          }}
        />
      )}
      {paste.box}
    </>
  );

  const overlays = (
    <>
      <ImportNotice
        notice={notice}
        onDismiss={() => {
          setNotice(null);
          // Back to the menu the import started from, not the page.
          trigger.current?.focus();
        }}
      />
      {notExported === null ? null : (
        <NotExportedList
          list={notExported}
          onClose={() => setNotExported(null)}
          returnTo={trigger}
        />
      )}
      {plan === null ? null : (
        <ImportPreview
          plan={plan.plan}
          groups={plan.groups}
          startGroup={paste.shared.lastGroup}
          {...(plan.without === undefined ? {} : { without: plan.without })}
          onCancel={() => setPlan(null)}
          onApply={apply}
          {...(catalogue === undefined ? {} : { catalogue })}
        />
      )}
    </>
  );

  return { menu, overlays, colours: paste.shared };
}

/**
 * The import planned without the starter values, where the preview offers
 * to remove them ({@link offersStarterRemoval}); undefined where it doesn't.
 */
async function offeredWithoutStarters(
  planned: ReadyPlan,
  into: SiteTokenSet,
  starter: StarterValuesSource | undefined,
  replan: (into: SiteTokenSet) => ImportPlan
): Promise<ReadyPlan | undefined> {
  const offered = await offersStarterRemoval(
    planned.incoming,
    into,
    starter,
    new AbortController().signal
  );
  if (!offered || starter === undefined) return undefined;
  const without = planWithoutStarters(planned, into, starter.values, replan);
  return without.ok ? without : undefined;
}

/**
 * What the chosen files would change, before anything does.
 *
 * Counts first, then the conflicts, each with its own choice, then what the
 * files hold that this site cannot (listed, not dropped silently).
 */
function ImportPreview({
  plan: whole,
  groups,
  startGroup,
  without,
  onCancel,
  onApply,
  catalogue,
}: {
  plan: ReadyPlan;
  /** The site's color groups, in the order the panel lists them. */
  groups: readonly string[];
  /** The group last opened in the Colours tab, which the question starts on. */
  startGroup: string | undefined;
  /**
   * The plan without the starter spacing and radius, where the preview
   * offers to remove them. Absent: not offered.
   */
  without?: ReadyPlan;
  onCancel: () => void;
  onApply: (
    choices: ReadonlyMap<string, ConflictChoice>,
    ungroupedInto: string | undefined,
    ticked: { starters: boolean; taken: (ready: ReadyPlan) => ReadyPlan }
  ) => void;
  catalogue?: ImportCatalogue;
}): React.JSX.Element {
  const [choices, setChoices] = React.useState<Map<string, ConflictChoice>>(
    () => new Map()
  );
  // Unticked until the author says: removing is never the default.
  const [dropStarters, setDropStarters] = React.useState(false);
  // Ticked, the preview shows what the import does without them, and
  // without the dark values a changed color would keep where that is ticked.
  const darks = useDarkRemoval(whole, dropStarters ? without : undefined);
  const { plan } = darks;
  // Where the colors without a group go, once the author has said; a new
  // group's name while it is being typed.
  const colours = useImportColours(plan, groups, startGroup);
  const styles = plan.extras.textStyles;
  const counts = [
    count(plan.added.length, "to add"),
    count(plan.changed.length, "to update"),
    count(plan.unchanged.length, "unchanged"),
    count(plan.conflicts.length, "to settle"),
    count(
      styles.added.length + styles.updated.length,
      styles.added.length + styles.updated.length === 1
        ? "text style"
        : "text styles"
    ),
  ].filter(part => part !== "");
  const alsoInFile = siteDataLines(plan.extras.site);
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onCancel();
      }}
    >
      <DialogContent className="nx-vars-import">
        <DialogHeader>
          <DialogTitle>Import variables</DialogTitle>
          <DialogDescription>{counts.join(" · ")}</DialogDescription>
        </DialogHeader>
        <div className="nx-vars-import__body">
          <ImportColours plan={plan} groups={groups} choice={colours} />
          <NameList
            title="Updated (a dark value, a name or a note this site lacks, or another tool's data)"
            names={plan.changed.map(tokenDisplayLabel)}
          />
          <NameList
            title={WORDS.textStyles}
            names={[
              ...styles.added.map(sharedStyleName),
              ...styles.updated.map(
                style => `${sharedStyleName(style)} (updated)`
              ),
            ]}
          />
          {alsoInFile.length === 0 ? null : (
            <section className="nx-vars-import__section">
              <h3>{WORDS.alsoInFile}</h3>
              <ul className="nx-vars-import__skipped">
                {alsoInFile.map(line => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </section>
          )}
          {plan.extras.missingFonts.length === 0 ? null : (
            <MissingFonts
              families={plan.extras.missingFonts}
              {...(catalogue === undefined ? {} : { catalogue })}
            />
          )}
          {plan.conflicts.length === 0 ? null : (
            <section className="nx-vars-import__section">
              <h3>Different from this site</h3>
              <ul className="nx-vars-import__conflicts">
                {plan.conflicts.map(conflict => {
                  const name = tokenDisplayLabel(conflict.mine);
                  const choice = choices.get(conflict.identity) ?? "use";
                  return (
                    <li key={conflict.identity}>
                      <span className="nx-vars-import__name">{name}</span>
                      {/* Every field that differs, so a conflict over a
                          dark value or a name says which and how. */}
                      <dl className="nx-vars-import__fields">
                        {conflict.fields.map(field => (
                          <div key={field.field}>
                            <dt>{field.field}</dt>
                            <dd className="nx-vars-import__values">
                              {`${field.mine} → ${field.imported}`}
                            </dd>
                          </div>
                        ))}
                      </dl>
                      <div
                        className="nx-vars__seg"
                        role="radiogroup"
                        aria-label={`${name}: keep or use`}
                      >
                        {(["keep", "use"] as const).map(option => (
                          <button
                            key={option}
                            type="button"
                            role="radio"
                            aria-checked={choice === option}
                            onClick={() =>
                              setChoices(held =>
                                new Map(held).set(conflict.identity, option)
                              )
                            }
                          >
                            {option === "keep" ? "Keep mine" : "Use imported"}
                          </button>
                        ))}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {darks.offer}
          {without !== undefined ? (
            <StarterRemovalOffer
              checked={dropStarters}
              onChange={setDropStarters}
            />
          ) : null}
          {plan.labelClashes.length === 0 ? null : (
            <section className="nx-vars-import__section">
              <h3>Names used twice</h3>
              <ul className="nx-vars-import__skipped">
                {plan.labelClashes.map(name => (
                  <li key={name}>
                    {`Two variables would be called "${name}". Keep this site's version of one, or rename one before importing.`}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {plan.skipped.length === 0 ? null : (
            <section className="nx-vars-import__section">
              <h3>Skipped</h3>
              <ul className="nx-vars-import__skipped">
                {plan.skipped.map((line, at) => (
                  <li key={`${String(at)}-${line}`}>{line}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!colours.ready}
            onClick={() =>
              onApply(choices, colours.into, {
                starters: dropStarters,
                taken: darks.taken,
              })
            }
          >
            Import
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * An import's variables stored through the host's write that answers what
 * it stored, answering whether ALL were. Anything less is said here: none
 * as "nothing was imported", and a save the site took in part as `partly`
 * (some variables are stored, so "nothing" would be untrue) with the reason
 * the rest was refused.
 */
async function storeVariables(
  storeNow: (tokens: SiteTokenSet) => Promise<boolean | VariablesStored>,
  tokens: SiteTokenSet,
  refuse: (headline: string, detail?: readonly string[]) => void,
  partly = "Only some of the variables were saved."
): Promise<boolean> {
  const stored = asStored(await storeNow(tokens).catch(() => false));
  if (stored.stored === "none") {
    refuse("The variables weren't saved, so nothing was imported.");
  }
  if (stored.stored === "part") {
    refuse(partly, stored.why === undefined ? [] : [stored.why]);
  }
  return stored.stored === "all";
}

/**
 * An import with text styles, stored in three writes the host keeps as one
 * step of its history (`oneStep`): the variables (and the site's other
 * design data) first, since the site refuses a text style naming a variable
 * it doesn't hold; then the text styles; then the Site text rows, which may
 * follow them. One Undo takes them back in the opposite order, which the site
 * accepts at each write: it refuses to remove a text style while a row still
 * follows it. Answers what was stored: everything, the variables only, or nothing beyond what
 * {@link storeVariables} has said.
 */
async function importInSteps(steps: {
  /** The import's variables, with the site's own Site text kept. */
  variables: SiteTokenSet;
  classes: ClassListEdit;
  /** The import whole, laid over the variables as they are then. */
  rows: () => SiteTokenSet | undefined;
  writers: {
    storeNow: (tokens: SiteTokenSet) => Promise<boolean | VariablesStored>;
    edit: EditClasses;
    onChange: (tokens: SiteTokenSet) => void;
  };
  refuse: (headline: string, detail?: readonly string[]) => void;
}): Promise<"all" | "variables" | "nothing"> {
  const { writers, refuse } = steps;
  // The text styles may name a refused variable, so after a save in part
  // they and the Site text following them wait for the author to fix it and
  // import again.
  const stored = await storeVariables(
    writers.storeNow,
    steps.variables,
    refuse,
    `Only some of the variables were saved, so the text styles and ${EDITOR_WORDS.siteText} weren't imported.`
  );
  if (!stored) return "nothing";
  const refusal = await writers
    .edit(steps.classes)
    .catch(() => "The text styles couldn't be saved.");
  if (refusal !== undefined) {
    refuse(
      `The text styles weren't imported, so neither was ${EDITOR_WORDS.siteText}.`,
      [refusal]
    );
    return "variables";
  }
  const rows = steps.rows();
  if (rows !== undefined) writers.onChange(rows);
  return "all";
}

/**
 * The variables as they are with the Site text rows the import takes laid
 * over the rows as they are then, or `undefined` where that changes
 * nothing. Only those rows: the variables were stored by the first step and
 * any other row edited since stands.
 */
function withRows(
  now: SiteTokenSet,
  rows: SiteTokenSet["siteText"]
): SiteTokenSet | undefined {
  if (rows === undefined) return undefined;
  const next = { ...now.siteText, ...rows };
  return sameJsonValue(now.siteText ?? {}, next)
    ? undefined
    : { ...now, siteText: next };
}

/**
 * `tokens` with the import's own Site text rows (`rows`) held back: each
 * of those roles keeps the row `site` holds, to be laid over by the last
 * step. Every other row is the one `tokens` holds, which a changed fluid
 * range has already remade.
 */
function withSiteRowsOf(
  tokens: SiteTokenSet,
  site: SiteTokenSet,
  rows: SiteTokenSet["siteText"]
): SiteTokenSet {
  const { siteText: merged, ...rest } = tokens;
  const kept: Record<string, unknown> = { ...merged };
  for (const role of Object.keys(rows ?? {})) {
    const own = site.siteText?.[role as keyof typeof site.siteText];
    if (own === undefined) delete kept[role];
    else kept[role] = own;
  }
  return Object.keys(kept).length === 0 ? rest : { ...rest, siteText: kept };
}

/**
 * What an import is planned against: the site's text styles where the host
 * can store the file's (it has both writers an import's steps go through), and its fonts where the host says which it has.
 */
function importContext(
  host: {
    readonly onEditClasses?: EditClasses | undefined;
    readonly storeTokensNow?:
      | ((tokens: SiteTokenSet) => Promise<boolean | VariablesStored>)
      | undefined;
    readonly currentClasses?:
      | (() => readonly NamedClass[] | undefined)
      | undefined;
    readonly breakpoints?: BreakpointSet | undefined;
  },
  fonts: FontChoices | undefined
): ImportContext {
  return {
    ...(host.onEditClasses === undefined || host.storeTokensNow === undefined
      ? {}
      : { textStyles: host.currentClasses?.() ?? [] }),
    ...(fonts?.faces === undefined
      ? {}
      : { faces: [...fonts.faces, ...fonts.fromCode] }),
    ...(host.breakpoints === undefined
      ? {}
      : { breakpoints: host.breakpoints }),
  };
}

/**
 * What an import's toast says it stored: "Imported 3 variables.", or with
 * the text styles beside them, "Imported 3 variables and 2 text styles.".
 */
function importedWords(variables: number, textStyles: number): string {
  const said = counted(variables, "variable", "variables");
  return textStyles === 0
    ? `Imported ${said}.`
    : `Imported ${said} and ${counted(textStyles, "text style", "text styles")}.`;
}

/** "3 to add", or nothing for none. */
function count(n: number, words: string): string {
  return n === 0 ? "" : `${String(n)} ${words}`;
}

function NameList({
  title,
  names,
}: {
  title: string;
  names: readonly string[];
}): React.JSX.Element | null {
  if (names.length === 0) return null;
  return (
    <section className="nx-vars-import__section">
      <h3>{title}</h3>
      <p className="nx-vars-import__names">{names.join(", ")}</p>
    </section>
  );
}

/**
 * "What wasn't exported": each variable a file did not write as other tools
 * read it, what happened to it, and why, in plain words.
 */
function NotExportedList({
  list,
  onClose,
  returnTo,
}: {
  list: NotExported;
  onClose: () => void;
  returnTo: React.RefObject<HTMLButtonElement | null>;
}): React.JSX.Element {
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="nx-design-gaps"
        // Opened from a toast that has gone, so focus returns to the menu
        // the export started from.
        onCloseAutoFocus={event => {
          event.preventDefault();
          returnTo.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{WORDS.notExported}</DialogTitle>
          <DialogDescription>{list.from}</DialogDescription>
        </DialogHeader>
        <ul className="nx-design-gaps__list">
          {list.gaps.map(gap => (
            <li key={gapKey(gap)} className="nx-design-gaps__row">
              <span className="nx-design-gaps__name">
                {gap.label ?? "The whole file"}
              </span>
              <span
                className="nx-design-gaps__outcome"
                data-outcome={gap.outcome}
              >
                {OUTCOME_WORDS[gap.outcome]}
              </span>
              <span className="nx-design-gaps__why">{gap.why}</span>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What happened to a variable, as the list says it. */
const OUTCOME_WORDS: Readonly<Record<ExportGap["outcome"], string>> = {
  kept: WORDS.kept,
  "left-out": WORDS.leftOut,
  "without-data": WORDS.withoutData,
};

/** One entry per variable and outcome, however many files named it. */
function oncePerVariable(gaps: readonly ExportGap[]): ExportGap[] {
  const seen = new Map<string, ExportGap>();
  for (const gap of gaps) {
    if (!seen.has(gapKey(gap))) seen.set(gapKey(gap), gap);
  }
  return [...seen.values()];
}

function gapKey(gap: ExportGap): string {
  return `${gap.outcome}|${gap.name ?? gap.why}`;
}

/**
 * A message that stays until the author dismisses it: what an import could
 * not bring in, each value named with why. A toast that left by itself would
 * take the only list of what did not arrive with it.
 */
function sayUntilDismissed(
  tone: "error" | "warning",
  headline: string,
  detail: readonly string[]
): void {
  toast[tone](headline, {
    ...(detail.length === 0
      ? {}
      : {
          description: (
            <ul className="nx-design-toast__list">
              {detail.map((line, at) => (
                <li key={`${String(at)}-${line}`}>{line}</li>
              ))}
            </ul>
          ),
        }),
    duration: Number.POSITIVE_INFINITY,
    cancel: { label: "Dismiss", onClick: () => undefined },
  });
}

/** "1 file", "2 files": a count with the word that fits it. */
function counted(n: number, one: string, many: string): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

/**
 * Hand a generated file to the browser. Revoked on a later task, because the
 * download the click starts is asynchronous and revoking now can cancel it.
 */
function download(made: ExportResult): void {
  const url = URL.createObjectURL(new Blob([made.text], { type: made.mime }));
  const link = window.document.createElement("a");
  link.href = url;
  link.download = made.filename;
  link.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}
