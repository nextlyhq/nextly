/**
 * The Colours tab's foot, pinned under its list: "+ Add color", which opens
 * the one Add color form beside it (`colour-add.tsx`), "New group", "Paste
 * colors…", which opens the box that adds a whole list, and the "Show
 * built-in colors" switch. "+ Add color" here adds to any group, folded or
 * not; each group's own opens the same form, started on that group.
 *
 * Drawn inside the colour groups' host, which "New group" and the groups'
 * names are read from.
 *
 * @module colours-tab-foot
 */
import type { SiteToken, SiteTokenSet } from "@nextlyhq/blocks-engine";
import { ClipboardPaste } from "lucide-react";
import * as React from "react";

import { PASTE_COLOR_WORDS } from "../../glossary/editor-words";

import { ColourAdd, type PinnedAdd } from "./colour-add";
import { NewGroupButton } from "./colour-group-ui";
import { colourGroups } from "./colour-groups";
import { ColoursTabEnd } from "./colours-of-view";
import type { ColoursShared } from "./paste-colours";
import type { OnAddTo } from "./tokens-panel-open-variable";
import type { VariableGroup } from "./tokens-studio";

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
          {/* The one Add color form, as each group's own add opens it. */}
          <ColourAdd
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
