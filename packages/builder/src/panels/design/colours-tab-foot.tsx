/**
 * The Colours tab's foot, pinned under its list: "+ Add color", which opens
 * the add editor beside it, "New group", "Paste colors…", which opens the
 * box that adds a whole list, and the "Show built-in colors" switch. "+ Add color" here adds to any group, folded or not, as each
 * group's own add row adds to that group.
 *
 * Drawn inside the colour groups' host, which "New group" and the groups'
 * names are read from.
 *
 * @module colours-tab-foot
 */
import {
  tokenIdentity,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { Popover } from "@nextlyhq/ui";
import { ClipboardPaste, Plus } from "lucide-react";
import * as React from "react";

import { PASTE_COLOR_WORDS } from "../../glossary/editor-words";

import { ColourGroupHostContext, NewGroupButton } from "./colour-group-ui";
import { colourGroups } from "./colour-groups";
import { ColoursTabEnd } from "./colours-of-view";
import type { ColoursShared } from "./paste-colours";
import type { OnAddTo } from "./tokens-panel-open-variable";
import type { VariableGroup } from "./tokens-studio";
import { ColourAddEditor } from "./variable-adds";
import { BesidePanelAnchor, BesidePanelContent } from "./variable-popup-parts";

/** What a pinned add hands back: the colours with the new one, and where. */
export interface PinnedAdd {
  readonly tokens: SiteTokenSet;
  readonly at: number;
  readonly group: string | undefined;
}

/** The foot, on the Colours tab only. */
export function ColoursTabFoot({
  groups,
  tokens,
  current,
  readOnly,
  searching,
  suppliedOf,
  startGroup,
  colours,
  onSetting,
  onAdd,
}: {
  groups: readonly { readonly group: VariableGroup }[];
  /**
   * Whether a search narrows the list: a group made then isn't drawn until
   * it is cleared, so "New group" waits too.
   */
  searching: boolean;
  tokens: SiteTokenSet;
  /** The site's colours as they are now, which an add builds on. */
  current: () => SiteTokenSet;
  readOnly: boolean;
  suppliedOf: (identity: string) => SiteToken | undefined;
  /** The group the add editor's menu starts on. */
  startGroup: string | undefined;
  /** What the header shares: Paste colors, which this foot opens too. */
  colours: ColoursShared;
  /** Writes the built-in colours setting, saved at once. */
  onSetting: (tokens: SiteTokenSet) => void;
  onAdd: (added: PinnedAdd) => void;
}): React.JSX.Element | null {
  if (!groups.some(group => group.group === "colours")) return null;
  return (
    <div className="nx-colours-foot">
      {readOnly ? null : (
        <div className="nx-colours-foot__adds">
          <PinnedColourAdd
            tokens={tokens}
            current={current}
            suppliedOf={suppliedOf}
            startGroup={startGroup}
            onAdd={onAdd}
          />
          {searching ? null : <NewGroupButton />}
        </div>
      )}
      {colours.openPaste === undefined ? null : (
        <button
          ref={colours.foot}
          type="button"
          className="nx-vars__add-row nx-colours-foot__paste"
          aria-haspopup="dialog"
          onClick={event => colours.openPaste?.(event.currentTarget)}
        >
          <ClipboardPaste aria-hidden="true" size={14} />
          {PASTE_COLOR_WORDS.open}
        </button>
      )}
      <ColoursTabEnd
        groups={groups}
        tokens={tokens}
        readOnly={readOnly}
        onChange={onSetting}
      />
    </div>
  );
}

/**
 * "+ Add color" and the add editor it opens beside the panel. Nothing is
 * written until the editor's own "Add color"; Cancel, Escape or a click
 * outside leave the colours as they were.
 *
 * Once a colour is added, focus goes to its row, its group opened for it;
 * where a search or a filter hides the row, focus stays on this button. A
 * line read out says what was added either way.
 */
function PinnedColourAdd({
  tokens,
  current,
  suppliedOf,
  startGroup,
  onAdd,
}: {
  tokens: SiteTokenSet;
  current: () => SiteTokenSet;
  suppliedOf: (identity: string) => SiteToken | undefined;
  startGroup: string | undefined;
  onAdd: (added: PinnedAdd) => void;
}): React.JSX.Element {
  const host = React.useContext(ColourGroupHostContext);
  const [open, setOpen] = React.useState(false);
  const [said, setSaid] = React.useState("");
  const line = React.useRef<HTMLDivElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  // The row key of the colour just added, which focus goes to.
  const added = React.useRef<string | null>(null);
  const names = [
    ...colourGroups(tokens).map(group => group.name),
    ...(host?.pending ?? []),
  ];
  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <BesidePanelAnchor row={line} />
      <div className="nx-colours-foot__add" ref={line}>
        <button
          ref={button}
          type="button"
          className="nx-vars__add-row"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            added.current = null;
            setSaid("");
            setOpen(true);
          }}
        >
          <Plus aria-hidden="true" size={14} />
          Add color
        </button>
        <span className="nx-sr-only" role="status">
          {said}
        </span>
      </div>
      <BesidePanelContent
        className="nx-vars-editor"
        aria-label="Add a color"
        onCloseAutoFocus={event => {
          const key = added.current;
          event.preventDefault();
          // Closed without adding (Cancel, Escape, a click outside): focus
          // goes back to this button, which opened it but isn't the
          // popover's own trigger, so nothing else would put it there.
          if (key === null) {
            button.current?.focus();
            return;
          }
          // Once the panel has drawn the new row in its opened group.
          window.setTimeout(() => {
            const row =
              button.current?.ownerDocument.querySelector<HTMLElement>(
                `[data-variable-key="${CSS.escape(key)}"]`
              );
            (row ?? button.current)?.focus();
          }, 0);
        }}
      >
        {open ? (
          <ColourAddEditor
            tokens={tokens}
            current={current}
            suppliedOf={suppliedOf}
            groups={names}
            startGroup={startGroup}
            onCancel={() => setOpen(false)}
            onAdd={made => {
              const token = made.tokens.tokens[made.at];
              // The group it lands in, a derived one included: a first
              // colour on a site with none named joins the default group.
              const group =
                token === undefined
                  ? undefined
                  : (token.group ??
                    colourGroups(made.tokens).find(each =>
                      each.identities.includes(tokenIdentity(token))
                    )?.name);
              added.current = token === undefined ? null : tokenIdentity(token);
              const name = token?.label ?? "New color";
              setSaid(
                group === undefined
                  ? `${name} added`
                  : `${name} added to ${group}`
              );
              onAdd({ ...made, group });
              setOpen(false);
            }}
          />
        ) : null}
      </BesidePanelContent>
    </Popover>
  );
}

/**
 * The panel's folds as the foot reads and wraps them: whether a group is
 * folded, by its fold key, and how to fold or open one. The same shape as
 * the panel's own `GroupFolds`, which the panel hands in.
 */
interface FoldsHost {
  readonly folded: Pick<ReadonlySet<string>, "has">;
  readonly onFold: (group: string, folded: boolean) => void;
}

/** What a named group of colours' fold key starts with. */
const COLOUR_GROUP_FOLD = "colour-group:";

/** What a named group of colours keeps its fold under. */
export function colourGroupFoldKey(name: string): string {
  return `${COLOUR_GROUP_FOLD}${name}`;
}

/** A colour group's name from its fold key, or nothing for another key. */
function colourGroupOfFold(key: string): string | undefined {
  return key.startsWith(COLOUR_GROUP_FOLD)
    ? key.slice(COLOUR_GROUP_FOLD.length)
    : undefined;
}

/** The commit key of a colour added from the Colours tab's foot. */
const PINNED_ADD_KEY = "pinned-colour-add";

/**
 * The view's side of the pinned "Add color": the named group of colours last
 * opened or added to, which its Group menu starts on. Hands back the folds
 * and the add rows' add, each noting the group it opens or adds to; where
 * the menu starts; and what a pinned add does: it commits the colours, then
 * notes and opens the colour's group, so focus finds its row there.
 */
export function usePinnedAdd<Folds extends FoldsHost>(
  hosted: Folds | undefined,
  /** The site's colours, or nothing while they load. */
  tokens: SiteTokenSet | undefined,
  add: OnAddTo,
  commitFrom: (key: string) => (next: SiteTokenSet) => void,
  /**
   * The header's: the group last opened or added to, kept there so Paste
   * colors and an import start on it too, and the group a paste added to.
   */
  colours: ColoursShared
): {
  readonly folds: FoldsHost | undefined;
  readonly addTo: OnAddTo;
  readonly startGroup: string | undefined;
  readonly onAdd: (added: PinnedAdd) => void;
} {
  const { lastGroup: last, noteGroup: setLast, pastes } = colours;
  const folds = useNotedFolds(hosted, setLast);
  // A paste's group opens once, so its new colours are in view; the tab
  // drawn again later leaves the groups as the author left them.
  const latest = React.useRef({ folds, take: colours.takePasted });
  latest.current = { folds, take: colours.takePasted };
  React.useEffect(() => {
    const group = latest.current.take();
    if (group === undefined) return;
    const key = colourGroupFoldKey(group);
    const now = latest.current.folds;
    if (now?.folded.has(key) === true) now.onFold(key, false);
  }, [pastes]);
  return {
    folds,
    addTo: (what, from, group) => {
      if (group !== undefined) setLast(group);
      add(what, from, group);
    },
    startGroup:
      tokens === undefined ? undefined : startGroupOf(last, tokens, folds),
    onAdd: added => {
      commitFrom(PINNED_ADD_KEY)(added.tokens);
      if (added.group === undefined) return;
      setLast(added.group);
      const key = colourGroupFoldKey(added.group);
      if (folds?.folded.has(key) === true) folds.onFold(key, false);
    },
  };
}

/**
 * The host's folds, noting each named group of colours as it is opened, so
 * the pinned "Add color" starts on the group last opened.
 */
function useNotedFolds<Folds extends FoldsHost>(
  folds: Folds | undefined,
  note: (group: string) => void
): FoldsHost | undefined {
  return React.useMemo(
    () =>
      folds === undefined
        ? undefined
        : {
            folded: folds.folded,
            onFold: (key: string, folded: boolean) => {
              const group = colourGroupOfFold(key);
              if (!folded && group !== undefined) note(group);
              folds.onFold(key, folded);
            },
          },
    [folds, note]
  );
}

/**
 * Where the pinned "Add color" starts its Group menu: the group last opened
 * or added to while it still exists under that name, else the first open.
 */
function startGroupOf(
  last: string | undefined,
  tokens: SiteTokenSet,
  folds: FoldsHost | undefined
): string | undefined {
  const named = colourGroups(tokens).some(group => group.name === last);
  return named ? last : firstOpenGroup(tokens, folds);
}

/** The first named group of colours left open, else the first of all. */
function firstOpenGroup(
  tokens: SiteTokenSet,
  folds: FoldsHost | undefined
): string | undefined {
  const names = colourGroups(tokens).map(group => group.name);
  return (
    names.find(name => !folds?.folded.has(colourGroupFoldKey(name))) ?? names[0]
  );
}
