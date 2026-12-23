"use client";

/**
 * The Colours tab's named groups as an author changes them: a group's name
 * renamed in place, its ⋯ menu ("Rename group", "Remove group"), "+ New
 * group", and dragging a colour onto a row or a group's heading.
 *
 * "+ New group" asks for the name first and makes nothing until it has one.
 * A new group holds no colour yet, and a group is the colours in it, so it
 * lives here, named, until a colour moves into it; from then on the colours
 * carry it. Every change writes only colours' display groups and the colour
 * order (`colour-groups`), never a code name, a value or the site's CSS.
 *
 * @module colour-group-ui
 */
import {
  MAX_TOKEN_LABEL_LENGTH,
  tokenLabelIssue,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
} from "@nextlyhq/ui";
import { Ellipsis, Pencil, Trash2 } from "lucide-react";
import * as React from "react";

import { DESIGN_ADD_WORDS as WORDS } from "../../glossary/editor-words";

import { AddForm, AddPopover, type AddFormHost } from "./add-popover";
import {
  colourGroups,
  moveColour,
  placeColour,
  removeColourGroup,
  renameColourGroup,
} from "./colour-groups";
import { DesignMenuItem } from "./design-menu-item";
import { useInPlaceField } from "./in-place-field";

/** What the Colours tab's groups share: the set, its writes, and the drafts. */
export interface ColourGroupHost {
  readonly tokens: SiteTokenSet;
  readonly readOnly: boolean;
  readonly commit: (next: SiteTokenSet) => void;
  /** Groups made with "+ New group" that no colour is in yet. */
  readonly pending: readonly string[];
  /** The group whose name is being edited in place. */
  readonly renaming: string | null;
  readonly setRenaming: (name: string | null) => void;
  /** The group whose ⋯ takes focus back once its rename is ended by a key. */
  readonly refocus: string | null;
  readonly setRefocus: (name: string | null) => void;
  /** Adds a group under the name given it. */
  readonly addPending: (name: string) => void;
  readonly renamePending: (from: string, to: string) => void;
  readonly dropPending: (name: string) => void;
  /** The colour being dragged, by identity. */
  readonly dragging: string | null;
  readonly setDragging: (identity: string | null) => void;
  /**
   * After a colour row moved by Alt+Up or Alt+Down, with the set the move
   * made: the panel keeps the row shown and focused where it is drawn now.
   */
  readonly onMoved?: (
    row: { readonly key: string; readonly identity: string },
    next: SiteTokenSet
  ) => void;
  /**
   * After a group is made (`from` absent) or renamed: the panel opens the
   * group under its new name where it was open, as a new one is.
   */
  readonly onNamed?: (from: string | undefined, to: string) => void;
}

export const ColourGroupHostContext: React.Context<
  ColourGroupHost | undefined
> = React.createContext<ColourGroupHost | undefined>(undefined);

/** The Colours tab's shared state, for its sections and rows. */
export function useColourGroupHost(
  tokens: SiteTokenSet,
  readOnly: boolean,
  commit: (next: SiteTokenSet) => void
): ColourGroupHost {
  const [drafts, setDrafts] = React.useState<readonly string[]>([]);
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const [refocus, setRefocus] = React.useState<string | null>(null);
  const [dragging, setDragging] = React.useState<string | null>(null);
  const real = colourGroups(tokens).map(group => group.name);
  // A draft a colour has moved into is a group like any other now, so it is
  // let go, not just hidden: kept, it would come back empty once that group
  // is renamed or removed.
  const pending = drafts.filter(name => !real.includes(name));
  if (pending.length !== drafts.length) setDrafts(pending);
  return {
    tokens,
    readOnly,
    commit,
    pending,
    renaming,
    setRenaming,
    refocus,
    setRefocus,
    addPending: name => setDrafts([...pending, name]),
    renamePending: (from, to) =>
      setDrafts(pending.map(name => (name === from ? to : name))),
    dropPending: name => setDrafts(pending.filter(draft => draft !== name)),
    dragging,
    setDragging,
  };
}

/** The groups' names, real then drafts, as a colour may be moved into them. */
export function useColourGroupNames(): readonly string[] {
  const host = React.useContext(ColourGroupHostContext);
  if (host === undefined) return [];
  return [
    ...colourGroups(host.tokens).map(group => group.name),
    ...host.pending,
  ];
}

/** Where a drop lands a dragged colour: in a group, before a colour or last. */
function drop(
  host: ColourGroupHost,
  group: string,
  before: string | undefined
): void {
  const dragged = host.dragging;
  host.setDragging(null);
  if (dragged === null) return;
  const next = placeColour(host.tokens, dragged, group, before);
  if (next !== host.tokens) host.commit(next);
}

/** The group a colour is listed in. */
function groupOf(tokens: SiteTokenSet, identity: string): string | undefined {
  return colourGroups(tokens).find(group => group.identities.includes(identity))
    ?.name;
}

/**
 * A colour row's move one place up or down the site's colour order, by
 * Alt+Up and Alt+Down; nothing for any other kind, which is not ordered.
 * The panel is told after, so the row keeps the focus where it is drawn.
 */
export function useColourRowMove(
  row: {
    readonly key: string;
    readonly identity: string;
    readonly kind: string;
  },
  tokens: SiteTokenSet,
  onChange: (tokens: SiteTokenSet) => void
): ((by: -1 | 1) => void) | undefined {
  const host = React.useContext(ColourGroupHostContext);
  if (row.kind !== "color") return undefined;
  return by => {
    const next = moveColour(tokens, row.identity, by);
    onChange(next);
    host?.onMoved?.(row, next);
  };
}

/**
 * A colour row's drag: it can be picked up, and a colour dropped on it lands
 * before it, in its group. Nothing where the colours are read-only.
 */
export function useColourRowDrag(row: {
  readonly identity: string;
  /** A colour's row is dragged; any other kind is not ordered. */
  readonly kind: string;
}): React.LiHTMLAttributes<HTMLLIElement> {
  const host = React.useContext(ColourGroupHostContext);
  const { identity } = row;
  if (row.kind !== "color" || host === undefined || host.readOnly) return {};
  return {
    draggable: true,
    onDragStart: event => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", identity);
      host.setDragging(identity);
    },
    onDragEnd: () => host.setDragging(null),
    onDragOver: event => {
      if (host.dragging === null) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    },
    onDrop: event => {
      event.preventDefault();
      event.stopPropagation();
      const group = groupOf(host.tokens, identity);
      if (group !== undefined) drop(host, group, identity);
    },
  };
}

/** A group heading's drop: a colour dropped on it goes to the group's end. */
export function useColourGroupDrop(
  name: string
): React.HTMLAttributes<HTMLDivElement> {
  const host = React.useContext(ColourGroupHostContext);
  if (host === undefined || host.readOnly) return {};
  return {
    onDragOver: event => {
      if (host.dragging === null) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    },
    onDrop: event => {
      event.preventDefault();
      drop(host, name, undefined);
    },
  };
}

/**
 * A named group's heading: its name and count, or the field renaming it,
 * and its ⋯ menu.
 */
export function ColourGroupHead({
  name,
  children,
}: {
  name: string;
  /** The heading as the panel draws it: the fold toggle with the count. */
  children: React.ReactNode;
}): React.JSX.Element {
  const host = React.useContext(ColourGroupHostContext);
  if (host === undefined) return <>{children}</>;
  if (host.renaming === name) return <GroupNameField host={host} name={name} />;
  return (
    <>
      {children}
      {host.readOnly ? null : <GroupMenu host={host} name={name} />}
    </>
  );
}

/** Why "Remove group" is grayed: a kit's colors are always in a group. */
const ONLY_GROUP = "The only group can't be removed";

/** The group's ⋯: "Rename group" and "Remove group", drawn as Design's are. */
function GroupMenu({
  host,
  name,
}: {
  host: ColourGroupHost;
  name: string;
}): React.JSX.Element {
  const pending = host.pending.includes(name);
  const only = colourGroups(host.tokens).length < 2 && !pending;
  const renamed = React.useRef(false);
  const more = React.useRef<HTMLButtonElement>(null);
  // A rename ended by Enter or Escape hands focus back here, where it began,
  // under the name the group has now.
  const { refocus, setRefocus } = host;
  React.useEffect(() => {
    if (refocus !== name) return;
    more.current?.focus();
    setRefocus(null);
  }, [refocus, setRefocus, name]);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          ref={more}
          type="button"
          className="nx-vars__icon-button nx-vars__more nx-colour-group__more"
          aria-label={`More actions for group ${name}`}
        >
          <Ellipsis aria-hidden="true" size={14} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="nx-vars__menu"
        // The name field takes focus; the menu does not take it back.
        onCloseAutoFocus={event => {
          if (!renamed.current) return;
          renamed.current = false;
          event.preventDefault();
        }}
      >
        <DesignMenuItem
          icon={Pencil}
          onSelect={() => {
            renamed.current = true;
            host.setRenaming(name);
          }}
        >
          Rename group
        </DesignMenuItem>
        <DropdownMenuSeparator />
        <DesignMenuItem
          icon={Trash2}
          danger
          reason={only ? ONLY_GROUP : undefined}
          onSelect={() => {
            if (pending) host.dropPending(name);
            else host.commit(removeColourGroup(host.tokens, name));
          }}
        >
          Remove group
        </DesignMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The name typed for a group, where it can be taken: not empty, storable as a
 * label, and no other group's. Otherwise nothing, and the old name stays.
 */
function acceptedName(
  host: ColourGroupHost,
  name: string,
  draft: string
): string | undefined {
  const next = draft.trim();
  const taken = [
    ...colourGroups(host.tokens).map(group => group.name),
    ...host.pending,
  ].filter(other => other !== name);
  const refused = next === "" || tokenLabelIssue(next) !== undefined;
  return refused || next === name || taken.includes(next) ? undefined : next;
}

/** A group's new name kept: a draft's in the drafts, any other's in the set. */
function keepName(host: ColourGroupHost, name: string, next: string): void {
  if (host.pending.includes(name)) host.renamePending(name, next);
  else host.commit(renameColourGroup(host.tokens, name, next));
  host.onNamed?.(name, next);
}

/**
 * The group's name in place: Enter or leaving keeps it, Escape keeps the old
 * one. An empty name, or one another group has, keeps the old one too.
 */
function GroupNameField({
  host,
  name,
}: {
  host: ColourGroupHost;
  name: string;
}): React.JSX.Element {
  const [draft, setDraft] = React.useState(name);
  const { field, done } = useInPlaceField();
  // Ended by a key, focus goes back to the group's ⋯; by leaving the field,
  // it stays where the author went.
  const finish = (keep: boolean, byKey: boolean): void => {
    if (done.current) return;
    done.current = true;
    host.setRenaming(null);
    const next = keep ? acceptedName(host, name, draft) : undefined;
    if (next !== undefined) keepName(host, name, next);
    if (byKey) host.setRefocus(next ?? name);
  };
  return (
    <input
      ref={field}
      className="nx-colour-group__name-field"
      aria-label="Group name"
      autoComplete="off"
      spellCheck={false}
      value={draft}
      maxLength={MAX_TOKEN_LABEL_LENGTH}
      onChange={event => setDraft(event.currentTarget.value)}
      onBlur={() => finish(true, false)}
      onKeyDown={event => {
        // The Enter that confirms an input method's text is not the end of
        // the name.
        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          finish(true, true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          finish(false, true);
        }
      }}
    />
  );
}

/** The one thing "+ New group" makes. */
const GROUP = [["group", "Group"]] as const;

/**
 * "+ New group", at the end of the Colours tab, drawn as the add rows are,
 * and the form it opens, which asks only for the group's name.
 */
export function NewGroupButton(): React.JSX.Element | null {
  const host = React.useContext(ColourGroupHostContext);
  if (host === undefined || host.readOnly) return null;
  return (
    <AddPopover
      words={WORDS.forms.group.title}
      kinds={GROUP}
      formName={() => WORDS.forms.group.title}
      lineClass="nx-colours-foot__add"
    >
      {(_kind, form) => <NewGroupForm host={host} form={form} />}
    </AddPopover>
  );
}

/** Why a name can't be a new group's, in words, or nothing. */
function newGroupIssue(
  host: ColourGroupHost,
  name: string
): string | undefined {
  if (name === "") return WORDS.groupNeedsName;
  const taken = [
    ...colourGroups(host.tokens).map(group => group.name),
    ...host.pending,
  ];
  return taken.includes(name) ? WORDS.groupTaken(name) : tokenLabelIssue(name);
}

/** The new group's form: its name, and no more. */
function NewGroupForm({
  host,
  form,
}: {
  host: ColourGroupHost;
  form: AddFormHost;
}): React.JSX.Element {
  const id = React.useId();
  const words = WORDS.forms.group;
  const [name, setName] = React.useState("");
  const [issue, setIssue] = React.useState<string | undefined>();
  const issueId = `${id}-issue`;
  const add = (another: boolean): void => {
    const named = name.trim();
    const refused = newGroupIssue(host, named);
    setIssue(refused);
    if (refused !== undefined) return;
    host.addPending(named);
    host.onNamed?.(undefined, named);
    // Its ⋯, where a rename leaves focus too: a group has no row of its own.
    form.added(
      WORDS.added(named),
      page =>
        [...page.querySelectorAll<HTMLElement>("[data-colour-group]")]
          .find(group => group.dataset.colourGroup === named)
          ?.querySelector<HTMLElement>(".nx-colour-group__more") ?? null,
      another
    );
  };
  return (
    <AddForm
      title={words.title}
      add={words.add}
      host={form}
      issue={{ id: issueId, text: issue }}
      onAdd={add}
    >
      <div className="nx-vars-editor__field">
        <label className="nx-vars-editor__label" htmlFor={id}>
          {WORDS.name}
        </label>
        <Input
          id={id}
          autoComplete="off"
          placeholder={WORDS.example(words.example)}
          value={name}
          maxLength={MAX_TOKEN_LABEL_LENGTH}
          aria-invalid={issue === undefined ? undefined : true}
          aria-describedby={issue === undefined ? undefined : issueId}
          onChange={event => {
            setName(event.currentTarget.value);
            setIssue(undefined);
          }}
        />
      </div>
    </AddForm>
  );
}
