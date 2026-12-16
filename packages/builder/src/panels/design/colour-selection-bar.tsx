"use client";

/**
 * Several colours chosen on the Colours tab, and the bar that acts on them:
 * "N selected", "Move to group ▸", "Remove…" and "Clear". The bar takes the
 * place of the tab's foot while two or more colours are chosen; with fewer,
 * the foot is drawn as it always is.
 *
 * Moving writes only display fields (each colour's group and the site's
 * order) in one write, so it is one Undo, and its notice offers Undo too.
 * Removing goes through the host's clean-up, which judges each colour again
 * before its write: a used colour stays, named with where it is used, and a
 * built-in colour is never sent. Escape or "Clear" let the selection go.
 *
 * @module colour-selection-bar
 */
import {
  MAX_TOKEN_LABEL_LENGTH,
  tokenLabelIssue,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Popover,
  PopoverTrigger,
  toast,
} from "@nextlyhq/ui";
import { FolderInput, FolderPlus } from "lucide-react";
import * as React from "react";

import { COLOUR_SELECTION_WORDS as WORDS } from "../../glossary/editor-words";
import { BuilderPopoverContent } from "../../popups/builder-popover";

import type { CleanUpColours, ColourCleanUpResult } from "./colour-cleanup";
import {
  ColourGroupHostContext,
  type ColourGroupHost,
} from "./colour-group-ui";
import { colourGroups, colourOrder } from "./colour-groups";
import {
  moveColoursToGroup,
  placesOf,
  putBack,
  type ColourMoveRecord,
} from "./colour-move-items";
import {
  CHOOSABLE_ROW,
  ColourChoiceContext,
  NO_COLOURS,
  inOrder,
  pruned,
  showsBar,
  type ColourChoice,
  type ColourSelection,
} from "./colour-selection";
import { DesignMenuItem } from "./design-menu-item";
import { removalOfSeveral, type ColourStays } from "./variable-removal";
import type { VariableUsageHere } from "./variable-usage-view";

/** What "Remove…" reads and writes through, from the panel's host. */
export interface SelectionRemoval {
  /** Usage, where the host reads it, so the confirm can say what stays. */
  readonly usage: VariableUsageHere | undefined;
  /** Whether the site's code or the engine supplies a colour. */
  readonly builtIn: (identity: string) => boolean;
  /** The colours the open page uses, its unsaved edits included. */
  readonly usedOnPage: ReadonlySet<string> | undefined;
  /** The host's clean-up; absent, "Remove…" is not offered. */
  readonly onCleanUp: CleanUpColours | undefined;
}

/** What the bar does past the selection itself. */
interface ScopeActions {
  readonly removal: SelectionRemoval;
  /**
   * Whether the bar is held up whatever is chosen: while a removal runs and
   * until its answer is read, which removed colours may leave fewer than two.
   */
  readonly holding: boolean;
  readonly hold: (holding: boolean) => void;
  /**
   * Says a move happened, with its Undo: put back on the colours as they
   * are when Undo is pressed, so nothing changed since is lost.
   */
  readonly moved: (
    words: string,
    places: ColourMoveRecord,
    commit: (next: SiteTokenSet) => void
  ) => void;
}

const ScopeActionsContext = React.createContext<ScopeActions | undefined>(
  undefined
);

/**
 * The Colours tab's selection, for its rows and its foot. Only where the
 * author may change Design: read-only, no colour can be chosen. Colours the
 * site no longer has drop out of the selection as they go.
 */
export function ColourSelectionScope({
  tokens,
  readOnly,
  removal,
  children,
}: {
  tokens: SiteTokenSet;
  readOnly: boolean;
  removal: SelectionRemoval;
  children: React.ReactNode;
}): React.JSX.Element {
  const [held, choose] = React.useState<ColourSelection>(NO_COLOURS);
  const [holding, hold] = React.useState(false);
  const present = React.useMemo(() => new Set(colourOrder(tokens)), [tokens]);
  const selection = pruned(held, present);
  const latest = React.useRef(tokens);
  latest.current = tokens;
  // The last move's notice: one at a time, and gone with the panel, so its
  // Undo never writes into a panel that is no longer there.
  const notice = React.useRef<string | number | undefined>(undefined);
  React.useEffect(
    () => () => {
      if (notice.current !== undefined) toast.dismiss(notice.current);
    },
    []
  );
  const choice = React.useMemo<ColourChoice>(
    () => ({ selection, choose }),
    [selection]
  );
  const actions: ScopeActions = {
    removal,
    holding,
    hold,
    moved: (words, places, commit) => {
      if (notice.current !== undefined) toast.dismiss(notice.current);
      notice.current = toast.success(words, {
        action: {
          label: WORDS.undo,
          onClick: () => commit(putBack(latest.current, places)),
        },
      });
    },
  };
  if (readOnly) return <>{children}</>;
  return (
    <ColourChoiceContext.Provider value={choice}>
      <ScopeActionsContext.Provider value={actions}>
        {children}
      </ScopeActionsContext.Provider>
    </ColourChoiceContext.Provider>
  );
}

/**
 * The tab's foot, or the bar in its place while two or more colours are
 * chosen. Drawn inside the colour groups' host, which the bar moves through.
 */
export function ColourSelectionFoot({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const choice = React.useContext(ColourChoiceContext);
  const actions = React.useContext(ScopeActionsContext);
  const host = React.useContext(ColourGroupHostContext);
  if (choice === undefined || actions === undefined || host === undefined) {
    return <>{children}</>;
  }
  const shown = showsBar(choice.selection);
  return (
    <>
      {shown || actions.holding ? (
        <ColourSelectionBar choice={choice} actions={actions} host={host} />
      ) : (
        children
      )}
      {/* Always drawn, so a screen reader hears the count as it changes,
          the first one included. */}
      <span className="nx-sr-only" role="status">
        {shown ? WORDS.selected(choice.selection.chosen.size) : ""}
      </span>
    </>
  );
}

/**
 * Ends the selection from the bar, which goes with it: the focus moves to
 * the first chosen row first, so it is not lost with the bar.
 */
function endFromBar(
  from: Element | null,
  chosen: readonly string[],
  choose: (next: ColourSelection) => void
): void {
  const first = chosen[0];
  choose(NO_COLOURS);
  if (from === null || first === undefined) return;
  const doc = from.ownerDocument;
  window.setTimeout(() => {
    // That row, or, where it went (removed), the first colour row left.
    (
      doc.querySelector<HTMLElement>(
        `[${CHOOSABLE_ROW}="${CSS.escape(first)}"]`
      ) ?? doc.querySelector<HTMLElement>(`.nx-vars [${CHOOSABLE_ROW}]`)
    )?.focus();
  }, 0);
}

/** Whether the author is on a Mac, where Cmd-click adds one more. */
function onMac(): boolean {
  if (typeof navigator === "undefined") return false;
  const agent: { platform?: string } | undefined = (
    navigator as Navigator & { userAgentData?: { platform?: string } }
  ).userAgentData;
  return /mac/i.test(agent?.platform ?? navigator.platform ?? "");
}

function ColourSelectionBar({
  choice,
  actions,
  host,
}: {
  choice: ColourChoice;
  actions: ScopeActions;
  host: ColourGroupHost;
}): React.JSX.Element {
  const { selection, choose } = choice;
  const bar = React.useRef<HTMLDivElement>(null);
  const chosen = inOrder(selection, colourOrder(host.tokens));
  const move = (group: string): void => {
    const places = placesOf(host.tokens, chosen);
    const next = moveColoursToGroup(host.tokens, chosen, group);
    if (next === host.tokens) return;
    // The first row's own key, read while it is drawn, so the panel opens
    // the group it went to and keeps the focus on it there.
    const first = chosen[0];
    const key = bar.current?.ownerDocument
      .querySelector<HTMLElement>(
        `[${CHOOSABLE_ROW}="${CSS.escape(first ?? "")}"]`
      )
      ?.getAttribute("data-variable-key");
    host.commit(next);
    choose(NO_COLOURS);
    if (first !== undefined && key !== null && key !== undefined) {
      host.onMoved?.({ key, identity: first }, next);
    }
    actions.moved(WORDS.moved(chosen.length, group), places, host.commit);
  };
  return (
    <div
      ref={bar}
      className="nx-colour-selection"
      role="region"
      aria-label={WORDS.region}
      onKeyDown={event => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        endFromBar(bar.current, chosen, choose);
      }}
    >
      <div className="nx-colour-selection__top">
        <span className="nx-colour-selection__count" aria-hidden="true">
          {WORDS.selected(chosen.length)}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => endFromBar(bar.current, chosen, choose)}
        >
          {WORDS.clear}
        </Button>
      </div>
      <div className="nx-colour-selection__acts">
        <MoveMenu host={host} chosen={chosen} onMove={move} />
        {actions.removal.onCleanUp === undefined ? null : (
          <RemoveChosen
            tokens={host.tokens}
            chosen={chosen}
            removal={actions.removal}
            onCleanUp={actions.removal.onCleanUp}
            hold={actions.hold}
            onDone={() => endFromBar(bar.current, chosen, choose)}
          />
        )}
      </div>
      <span className="nx-colour-selection__hint">
        {onMac() ? WORDS.hintMac : WORDS.hint}
      </span>
    </div>
  );
}

/**
 * "Move to group ▸": the groups, the one every chosen colour is in already
 * grayed with why, and "New group…", which asks for a name in place.
 */
function MoveMenu({
  host,
  chosen,
  onMove,
}: {
  host: ColourGroupHost;
  chosen: readonly string[];
  onMove: (group: string) => void;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const [asking, setAsking] = React.useState(false);
  const [name, setName] = React.useState("");
  const groups = colourGroups(host.tokens);
  const names = [...groups.map(group => group.name), ...host.pending];
  const inOne = new Set(
    groups
      .filter(group => group.identities.some(id => chosen.includes(id)))
      .map(group => group.name)
  );
  const only = inOne.size === 1 ? [...inOne][0] : undefined;
  const typed = name.trim();
  // The rule the site stores a group's name by, as a rename in place keeps.
  const issue = typed === "" ? undefined : tokenLabelIssue(typed);
  const usable = typed !== "" && issue === undefined;
  const said = React.useId();
  const opened = (next: boolean): void => {
    setOpen(next);
    if (!next) {
      setAsking(false);
      setName("");
    }
  };
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={opened}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          {WORDS.moveToGroup}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        collisionPadding={8}
        className="nx-vars__menu"
      >
        {asking ? (
          <form
            className="nx-colour-selection__new"
            // The menu keeps Tab to itself; in the form, Tab moves between
            // the name, Cancel and Move.
            onKeyDown={event => {
              if (event.key === "Tab") event.stopPropagation();
            }}
            onSubmit={event => {
              event.preventDefault();
              if (!usable) return;
              opened(false);
              onMove(typed);
            }}
          >
            <DropdownMenuLabel>
              {WORDS.moveNewHeading(chosen.length)}
            </DropdownMenuLabel>
            <Input
              autoFocus
              aria-label={WORDS.groupName}
              placeholder={WORDS.groupName}
              value={name}
              maxLength={MAX_TOKEN_LABEL_LENGTH}
              aria-invalid={issue === undefined ? undefined : true}
              aria-describedby={issue === undefined ? undefined : said}
              onChange={event => setName(event.target.value)}
              // The menu reads typed letters as a jump to an item: the field
              // keeps them, and Escape still closes the menu.
              onKeyDown={event => {
                if (event.key !== "Escape") event.stopPropagation();
              }}
            />
            {issue === undefined ? null : (
              <p id={said} className="nx-colour-selection__issue">
                {issue}
              </p>
            )}
            <div className="nx-colour-selection__new-acts">
              {/* The outline button at Move's height, as every builder
                  popup's Cancel is. */}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => opened(false)}
              >
                {WORDS.cancel}
              </Button>
              <Button type="submit" size="sm" disabled={!usable}>
                {WORDS.move}
              </Button>
            </div>
          </form>
        ) : (
          <>
            <DropdownMenuLabel>
              {WORDS.moveHeading(chosen.length)}
            </DropdownMenuLabel>
            {names.map(group => (
              <DesignMenuItem
                key={group}
                icon={FolderInput}
                reason={only === group ? WORDS.allIn(group) : undefined}
                onSelect={() => onMove(group)}
              >
                {group}
              </DesignMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="nx-vars__menu-item"
              onSelect={event => {
                // Kept open: the name is asked for in the menu itself.
                event.preventDefault();
                setAsking(true);
              }}
            >
              <FolderPlus
                aria-hidden="true"
                size={14}
                className="nx-vars__menu-icon"
              />
              <span className="nx-vars__menu-words">{WORDS.newGroup}</span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Where a removal stands: asked, running, or what the site answered, with
 * what stayed as it was asked, since the colours removed leave the
 * selection as they go.
 */
type RemoveStep =
  | { readonly kind: "asking" }
  | { readonly kind: "removing" }
  | {
      readonly kind: "settled";
      readonly result: ColourCleanUpResult;
      readonly stayed: readonly ColourStays[];
      /** How many were chosen when it was asked. */
      readonly asked: number;
    };

/**
 * "Remove…": asks first, naming what stays (built-in colours, and the ones
 * known to be used), then removes the rest through the host's clean-up and
 * says what went and what it kept.
 */
function RemoveChosen({
  tokens,
  chosen,
  removal,
  onCleanUp,
  hold,
  onDone,
}: {
  tokens: SiteTokenSet;
  chosen: readonly string[];
  removal: SelectionRemoval;
  onCleanUp: CleanUpColours;
  /** Holds the bar up while the removal runs and its answer is shown. */
  hold: (holding: boolean) => void;
  onDone: () => void;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const [step, setStep] = React.useState<RemoveStep>({ kind: "asking" });
  const plan = removalOfSeveral(
    tokens,
    chosen,
    removal.builtIn,
    removal.usage?.reachOf,
    removal.usedOnPage
  );
  const close = (): void => {
    if (step.kind === "removing") return;
    const settled = step.kind === "settled";
    setOpen(false);
    setStep({ kind: "asking" });
    if (!settled) return;
    hold(false);
    onDone();
  };
  const remove = async (): Promise<void> => {
    const stayed = plan.stay;
    const asked = chosen.length;
    setStep({ kind: "removing" });
    hold(true);
    // Every chosen colour but a built-in one: the site judges each again and
    // names where a used one is used, which the editor's count cannot.
    const sent = [
      ...plan.go,
      ...plan.stay.filter(each => each.kind === "used"),
    ].map(each => each.identity);
    let result: ColourCleanUpResult;
    try {
      result = await onCleanUp(sent);
    } catch {
      result = { kind: "refused", reason: WORDS.removeFailed };
    }
    if (
      result.kind === "done" &&
      result.kept.length === 0 &&
      stayed.length === 0
    ) {
      // All went: nothing more to say than the count.
      setOpen(false);
      setStep({ kind: "asking" });
      hold(false);
      toast.success(WORDS.removed(result.removed.length));
      onDone();
      return;
    }
    setStep({ kind: "settled", result, stayed, asked });
  };
  return (
    <Popover
      open={open}
      onOpenChange={next => (next ? setOpen(true) : close())}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          {WORDS.remove}
        </Button>
      </PopoverTrigger>
      <BuilderPopoverContent
        side="top"
        align="end"
        role="alertdialog"
        aria-label={WORDS.removeHeading(
          step.kind === "settled" ? step.asked : chosen.length
        )}
        className="nx-colour-selection__confirm"
      >
        {step.kind === "settled" ? (
          <RemoveSettled
            result={step.result}
            stayed={step.stayed}
            onClose={close}
          />
        ) : (
          <>
            <p className="nx-colour-selection__confirm-title">
              {WORDS.removeHeading(chosen.length)}
            </p>
            <StaysList stays={plan.stay.map(each => each.why)} />
            <div className="nx-colour-selection__confirm-acts">
              {/* The outline button at Remove's height, as every builder
                  popup's Cancel is. */}
              <Button type="button" variant="outline" size="sm" onClick={close}>
                {WORDS.cancel}
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={plan.go.length === 0 || step.kind === "removing"}
                aria-busy={step.kind === "removing" || undefined}
                onClick={() => void remove()}
              >
                {WORDS.removeGo(plan.go.length)}
              </Button>
            </div>
          </>
        )}
      </BuilderPopoverContent>
    </Popover>
  );
}

function StaysList({
  stays,
}: {
  stays: readonly string[];
}): React.JSX.Element | null {
  if (stays.length === 0) return null;
  return (
    <ul className="nx-colour-selection__stays">
      {stays.map(why => (
        <li key={why}>{why}</li>
      ))}
    </ul>
  );
}

/** What the site answered: what went, and what stayed, each with why. */
function RemoveSettled({
  result,
  stayed,
  onClose,
}: {
  result: ColourCleanUpResult;
  stayed: readonly ColourStays[];
  onClose: () => void;
}): React.JSX.Element {
  return (
    <>
      <p className="nx-colour-selection__confirm-title" role="status">
        {result.kind === "done"
          ? WORDS.removed(result.removed.length)
          : result.reason}
      </p>
      {result.kind === "done" ? (
        <StaysList
          stays={[
            ...stayed
              .filter(each => each.kind !== "used")
              .map(each => each.why),
            ...result.kept.map(each => each.reason),
          ]}
        />
      ) : null}
      <div className="nx-colour-selection__confirm-acts">
        <Button type="button" size="sm" onClick={onClose} autoFocus>
          {WORDS.close}
        </Button>
      </div>
    </>
  );
}
