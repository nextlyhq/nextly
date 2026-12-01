/**
 * Paste colors: a box beside the Design panel that takes a whole list of
 * colours at once, one per line, reads each line back as it is typed with
 * what will happen to it, and adds them all as one change.
 *
 * Opened from the Colours tab's foot and from the Design ⋯ menu. One box
 * serves both: the header holds it, so it stays while the tabs change under
 * it, and it opens beside whichever button opened it. The header also holds
 * the group last opened or added to, which this box and the foot's "Add
 * color" both start on.
 *
 * @module paste-colours
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  Button,
  DropdownMenuItem,
  Input,
  Popover,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  toast,
} from "@nextlyhq/ui";
import * as React from "react";

import {
  IMPORT_COLOR_WORDS,
  PASTE_COLOR_WORDS as WORDS,
} from "../../editor-words";

import { colourGroups } from "./colour-groups";
import {
  planPaste,
  unpasted,
  type PastePlan,
  type PasteRow,
} from "./paste-colours-plan";
import { BesidePanelAnchor, BesidePanelContent } from "./variable-popup-parts";
import { swatchStyle } from "./variable-swatch";

/** The group menu's value for "New group…"; a group's value is its name. */
const NEW_GROUP = "\u0000new-group";

/**
 * What the Design panel's header shares with its Colours tab: the named
 * group of colours last opened or added to, and Paste colors.
 */
export interface ColoursShared {
  readonly lastGroup: string | undefined;
  readonly noteGroup: (group: string) => void;
  /**
   * Opens Paste colors beside `at`, and gives focus back to `returnTo` (else
   * `at`) when it closes. Absent for a role that may not change the design.
   */
  readonly openPaste:
    | ((at: HTMLElement | null, returnTo?: HTMLElement | null) => void)
    | undefined;
  /**
   * The Colours tab's own "Paste colors…", while the tab is drawn: the ⋯
   * menu opens the box beside it there, where the colours are listed.
   */
  readonly foot: React.RefObject<HTMLButtonElement | null>;
  /**
   * The group a paste last added to, for the tab to open, and how many
   * pastes have been added, so one into the same group opens it again.
   */
  readonly pasted: { readonly group: string; readonly count: number } | null;
}

/**
 * The header's side of Paste colors: what it shares with the Colours tab,
 * and the box, drawn with the header's controls.
 *
 * `onChange` is the header's one write, which an import goes through too:
 * a paste is one change, so one Undo of the editor takes it all back. The
 * toast's own Undo writes the paste's reverse onto the variables as they
 * are by then, so an edit made since is kept.
 */
export function usePasteColours({
  currentTokens,
  onChange,
  readOnly,
}: {
  currentTokens: () => SiteTokenSet | undefined;
  onChange: (tokens: SiteTokenSet) => void;
  readOnly: boolean;
}): { readonly shared: ColoursShared; readonly box: React.JSX.Element } {
  const [lastGroup, setLastGroup] = React.useState<string | undefined>();
  const [open, setOpen] = React.useState(false);
  const [pasted, setPasted] = React.useState<ColoursShared["pasted"]>(null);
  const opener = React.useRef<HTMLElement | null>(null);
  const returnTo = React.useRef<HTMLElement | null>(null);
  const foot = React.useRef<HTMLButtonElement | null>(null);
  const offered = useOfferedToast();
  const openPaste = React.useCallback(
    (at: HTMLElement | null, back?: HTMLElement | null) => {
      opener.current = at;
      returnTo.current = back ?? at;
      setOpen(true);
    },
    []
  );
  const add = (plan: PastePlan, group: string): void => {
    onChange(plan.tokens);
    setOpen(false);
    setLastGroup(group);
    setPasted(was => ({ group, count: (was?.count ?? 0) + 1 }));
    offered.current = toast.success(WORDS.added(plan.adds, plan.updates), {
      action: {
        label: WORDS.undo,
        onClick: () => {
          onChange(unpasted(currentTokens() ?? plan.tokens, plan));
        },
      },
    });
  };
  const shared: ColoursShared = {
    lastGroup,
    noteGroup: setLastGroup,
    openPaste: readOnly ? undefined : openPaste,
    foot,
    pasted,
  };
  const box = (
    <Popover open={open} onOpenChange={setOpen} modal>
      <BesidePanelAnchor row={opener} />
      <BesidePanelContent
        className="nx-vars-editor nx-paste"
        aria-label={WORDS.title}
        onCloseAutoFocus={event => {
          // Back to the button that opened it, which isn't the popover's
          // own trigger, so nothing else would put focus there.
          event.preventDefault();
          returnTo.current?.focus();
        }}
      >
        {open ? (
          <PasteColoursBox
            current={currentTokens}
            startGroup={lastGroup}
            onCancel={() => setOpen(false)}
            onAdd={add}
          />
        ) : null}
      </BesidePanelContent>
    </Popover>
  );
  return { shared, box };
}

/**
 * The toast a paste raised, whose Undo builds on the variables as they are
 * when pressed. It goes with the header: past that, no write of its would
 * reach the site.
 */
function useOfferedToast(): React.RefObject<string | number | undefined> {
  const offered = React.useRef<string | number | undefined>(undefined);
  React.useEffect(() => {
    const dismiss = (): void => {
      const id = offered.current;
      if (id !== undefined) toast.dismiss(id);
    };
    return dismiss;
  }, []);
  return offered;
}

/**
 * "Paste colors…" in the Design ⋯ menu, for a role that may change the
 * design. Once the menu has closed, it opens the box beside the Colours
 * tab's own button where that tab is drawn, else beside ⋯, and gives focus
 * back to ⋯.
 */
export function PasteColoursItem({
  colours,
  menuButton,
}: {
  colours: ColoursShared;
  menuButton: React.RefObject<HTMLButtonElement | null>;
}): React.JSX.Element | null {
  const { openPaste, foot } = colours;
  if (openPaste === undefined) return null;
  return (
    <DropdownMenuItem
      onSelect={() => {
        window.setTimeout(() => {
          openPaste(foot.current ?? menuButton.current, menuButton.current);
        }, 0);
      }}
    >
      {WORDS.open}
    </DropdownMenuItem>
  );
}

/**
 * The box: the text, each line read, the group new colours go in, and Add.
 * Nothing is written until "Add N colors", which works the paste out again
 * on the variables as they are then, so an edit made meanwhile is kept.
 */
function PasteColoursBox({
  current,
  startGroup,
  onCancel,
  onAdd,
}: {
  current: () => SiteTokenSet | undefined;
  startGroup: string | undefined;
  onCancel: () => void;
  onAdd: (plan: PastePlan, group: string) => void;
}): React.JSX.Element {
  const id = React.useId();
  const tokens = current();
  const groups = colourGroups(tokens).map(group => group.name);
  const [text, setText] = React.useState("");
  const [renamed, setRenamed] = React.useState<ReadonlyMap<number, string>>(
    () => new Map()
  );
  const [picked, pick] = React.useState(
    startGroup !== undefined && groups.includes(startGroup)
      ? startGroup
      : (groups[0] ?? NEW_GROUP)
  );
  const [typed, type] = React.useState("");
  const group = picked === NEW_GROUP ? typed.trim() : picked;
  const plan = planPaste(text, tokens, { renamed, group });
  const ready = plan.adds + plan.updates;
  return (
    <div className="nx-vars-editor__body nx-paste__body" spellCheck={false}>
      <div className="nx-vars-editor__field">
        <label className="nx-vars-editor__label" htmlFor={`${id}-text`}>
          {WORDS.onePerLine}
        </label>
        <Textarea
          id={`${id}-text`}
          className="nx-paste__text"
          rows={6}
          autoFocus
          value={text}
          aria-describedby={`${id}-hint`}
          onChange={event => {
            setText(event.currentTarget.value);
            // Names typed in the list belong to the lines as they were.
            setRenamed(new Map());
          }}
        />
        <p id={`${id}-hint`} className="nx-paste__hint">
          {WORDS.hint}
        </p>
      </div>
      {plan.rows.length === 0 ? null : (
        <section
          className="nx-vars-editor__field"
          aria-labelledby={`${id}-read`}
        >
          <h3 id={`${id}-read`} className="nx-vars-editor__label">
            {WORDS.linesRead(plan.rows.length)}
          </h3>
          <ul className="nx-paste__list">
            {plan.rows.map(row => (
              <PasteLine
                key={row.line}
                row={row}
                typed={renamed.get(row.line)}
                onRename={name =>
                  setRenamed(was => new Map(was).set(row.line, name))
                }
              />
            ))}
          </ul>
        </section>
      )}
      <div className="nx-vars-editor__field">
        <label className="nx-vars-editor__label" htmlFor={`${id}-group`}>
          {WORDS.putInto}
        </label>
        <Select value={picked} onValueChange={pick}>
          <SelectTrigger id={`${id}-group`}>
            <SelectValue>
              {picked === NEW_GROUP
                ? IMPORT_COLOR_WORDS.newGroupOption
                : picked}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {groups.map(each => (
              <SelectItem key={each} value={each}>
                {each}
              </SelectItem>
            ))}
            <SelectItem value={NEW_GROUP}>
              {IMPORT_COLOR_WORDS.newGroupOption}
            </SelectItem>
          </SelectContent>
        </Select>
        {picked === NEW_GROUP ? (
          <Input
            className="nx-paste__group-name"
            aria-label={IMPORT_COLOR_WORDS.groupName}
            placeholder={IMPORT_COLOR_WORDS.groupName}
            autoComplete="off"
            value={typed}
            onChange={event => type(event.currentTarget.value)}
          />
        ) : null}
      </div>
      <div className="nx-paste__foot">
        <span className="nx-paste__sum" role="status">
          {plan.rows.length === 0
            ? ""
            : WORDS.summary(plan.adds, plan.updates, plan.skipped)}
        </span>
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          {WORDS.cancel}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={ready === 0 || group === ""}
          onClick={() => {
            onAdd(planPaste(text, current(), { renamed, group }), group);
          }}
        >
          {WORDS.add(ready)}
        </Button>
      </div>
    </div>
  );
}

/**
 * One line read: its swatch, its name to edit, its value and what will
 * happen to it; or, for a line that isn't a colour, the line and why.
 */
function PasteLine({
  row,
  typed,
  onRename,
}: {
  row: PasteRow;
  /** The name typed for it in the list, while there is one. */
  typed: string | undefined;
  onRename: (name: string) => void;
}): React.JSX.Element {
  const id = React.useId();
  const { status } = row;
  if (status.kind === "unreadable") {
    return (
      <li className="nx-paste__line nx-paste__line--bad">
        <span className="nx-vars__swatch nx-paste__swatch" aria-hidden="true" />
        <span className="nx-paste__raw">{row.raw.trim()}</span>
        <span className="nx-paste__meta">
          <span className="nx-paste__status nx-paste__status--bad">
            {WORDS.unreadable}
          </span>
        </span>
        <span className="nx-paste__why">{status.reason}</span>
      </li>
    );
  }
  const value = row.value ?? "";
  return (
    <li className="nx-paste__line">
      <span
        className="nx-vars__swatch nx-paste__swatch"
        aria-hidden="true"
        style={swatchStyle(value)}
      />
      <Input
        className="nx-paste__name"
        aria-label={WORDS.nameFor(value)}
        autoComplete="off"
        // Cleared, it shows the name the line gets anyway.
        value={typed ?? row.name}
        placeholder={row.name}
        aria-invalid={status.kind === "refused" ? true : undefined}
        aria-describedby={status.kind === "refused" ? `${id}-why` : undefined}
        onChange={event => onRename(event.currentTarget.value)}
      />
      <span className="nx-paste__meta">
        <span className="nx-paste__value">{value}</span>
        {status.kind === "refused" ? null : (
          <span className={`nx-paste__status nx-paste__status--${status.kind}`}>
            {status.kind === "new" ? WORDS.isNew : WORDS.updates(status.name)}
          </span>
        )}
      </span>
      {status.kind === "refused" ? (
        <span id={`${id}-why`} className="nx-paste__why">
          {status.reason}
        </span>
      ) : null}
    </li>
  );
}
