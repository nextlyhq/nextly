/**
 * The Colours tab's foot, pinned under its list: "+ Add color", which opens
 * the one Add color form beside it (`colour-add.tsx`), "New group", "Paste
 * colors…", which opens the box that adds a whole list, and the "Show
 * built-in colors" switch. "+ Add color" here files the colour in no group
 * and shows it selected, so its Move to group… is beside it; each group's
 * own opens the same form and files the colour in that group.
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
import { ClipboardPaste } from "lucide-react";
import * as React from "react";

import { PASTE_COLOR_WORDS } from "../../glossary/editor-words";

import type { AddedVariable, AddsHost, PinnedAdd } from "./adds-host";
import { ColourAdd } from "./colour-add";
import { NewGroupButton } from "./colour-group-ui";
import { ColoursTabEnd } from "./colours-of-view";
import type { ColoursShared } from "./paste-colours";
import type { VariableGroup } from "./tokens-studio";

/** The foot, on the Colours tab only. */
export function ColoursTabFoot({
  groups,
  tokens,
  current,
  readOnly,
  searching,
  suppliedOf,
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

/** What a variable an add form made commits under: no row's editor. */
const ADD_KEY = "add-form";

/**
 * The view's side of the add forms. Hands back the folds, noting the group
 * each opens, for Paste colors and an import to start on; what a group's own
 * Add color does: it commits the colours, then notes and opens the colour's
 * group, so focus finds its row there; what a list's own add does: the same,
 * for a value; and what the pinned Add color does: the colour is opened,
 * selected with its editor beside it, since no group was known for it and its
 * Move to group… is beside it. With "Add another" the form is still open, so
 * the pinned one's colour is only added, as a group's is.
 */
export function usePinnedAdd<Folds extends FoldsHost>(
  hosted: Folds | undefined,
  commitFrom: (key: string) => (next: SiteTokenSet) => void,
  /** Writes an added variable and opens it, selected; see `useOpenVariable`. */
  openAdded: (made: AddedVariable, from: HTMLElement | null) => void,
  /**
   * The header's: the group last opened or added to, kept there so Paste
   * colors and an import start on it, and the group a paste added to.
   */
  colours: ColoursShared
): {
  readonly folds: FoldsHost | undefined;
  /** A list's own add of a value, opening the list kept under that fold. */
  readonly onAddValue: AddsHost["onAddValue"];
  /** A group's own Add color. */
  readonly onAdd: (added: PinnedAdd) => void;
  /** The tab's pinned Add color. */
  readonly onPinnedAdd: (added: PinnedAdd) => void;
  /**
   * The row an add form added last, drawn even past its list's page: added
   * at the end of a long list, it would not mount, and focus would not find
   * it.
   */
  readonly added: string | null;
} {
  const { noteGroup: setLast, pastes } = colours;
  const folds = useNotedFolds(hosted, setLast);
  const [kept, setKept] = React.useState<string | null>(null);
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
  // A folded list opened, so the row added to it is drawn.
  const openList = (key: string): void => {
    if (folds?.folded.has(key) === true) folds.onFold(key, false);
  };
  // The group a colour is listed in, noted and opened.
  const shown = (group: string | undefined): void => {
    if (group === undefined) return;
    setLast(group);
    openList(colourGroupFoldKey(group));
  };
  const write = (added: AddedVariable): void => {
    const token = added.tokens.tokens[added.at];
    commitFrom(ADD_KEY)(added.tokens);
    if (token !== undefined) setKept(tokenIdentity(token));
  };
  const onAdd = (added: PinnedAdd): void => {
    write(added);
    shown(added.group);
  };
  return {
    folds,
    onAddValue: (added, fold) => {
      write(added);
      openList(fold);
    },
    onAdd,
    onPinnedAdd: added => {
      if (added.another) {
        onAdd(added);
        return;
      }
      openAdded(added, added.from);
      shown(added.group);
    },
    added: kept,
  };
}

/**
 * The host's folds, noting each named group of colours as it is opened, so
 * Paste colors and an import start on the group last opened.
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
