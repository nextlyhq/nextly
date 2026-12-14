"use client";

/**
 * A header & footer set's "Header" (or "Footer") picker, in its settings on
 * its own screen in the builder: a menu with pictures, like the page's
 * "Header & footer" menu. The published components marked "Use as" for the
 * area come first, then "Other components", then "None".
 *
 * Choosing writes the set form's area, so the canvas draws the choice at
 * once and the set's own Save and Publish store it, as the set's draft. The
 * pictures are read once the menu opens, so the panel never waits for them.
 *
 * @module admin/editor/header-footer/set-area-picker
 */
import type { LayoutRegion, RegionArea } from "@nextlyhq/blocks-engine";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@nextlyhq/ui";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from "react";

import {
  MAX_SET_AREA_CHOICES,
  type SetAreaChoice,
} from "../../../set-area-choices-contract";
import { OptionRow, PictureMenuPopover } from "../../header-footer-menu";
import { useSetPictures } from "../../header-footer-pictures";

import { useSetAreaChoices } from "./set-reads";
import { alsoUsedByWords } from "./set-separate-copy";

/** The value of the "None" row, which names no component. */
const NONE_VALUE = "none";

/** The value of the "+ Create a header" row, which names no component. */
const CREATE_VALUE = "create";

/** A part of the list set apart from the one above it, as a rule would. */
const PART_APART = "nx-pb-hf-choices__part";

/** More choices than this, and the menu offers a search above them. */
const SEARCH_ABOVE = 10;

/** How long typing pauses before the server is searched. */
const SEARCH_PAUSE_MS = 200;

/** `typed`, trimmed, once typing has paused. */
function useSettled(typed: string): string {
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSettled(typed.trim()), SEARCH_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  return settled;
}

/** What the area is called in the panel and in its rows. */
const AREA_LABELS: Readonly<Record<RegionArea, string>> = {
  header: "Header",
  footer: "Footer",
};

export interface SetAreaPickerProps {
  readonly area: RegionArea;
  /** The trigger's id, which the field's label names. */
  readonly id: string;
  /** The component the set's area names now, or none. */
  readonly value: string | undefined;
  /** Put a component in the area, or `null` for none. */
  readonly onChoose: (component: string | null) => void;
  readonly disabled: boolean;
  /** The other sets a component is also used by, said under its name. */
  readonly usedByOf?: (component: string) => readonly string[];
  /**
   * "+ Create a header" (or footer): makes a new one for the area, which is
   * then chosen. Absent, the row is not offered.
   */
  readonly onCreate?: () => void;
  /**
   * The id of a refusal said under the picker, which the trigger is then
   * described by and marked invalid with. Absent, there is none.
   */
  readonly errorId?: string;
}

/** The regions a choice draws in its picture: one instance, or none. */
function regionsOf(
  area: RegionArea,
  component: string | undefined
): LayoutRegion[] {
  return component === undefined ? [] : [{ area, componentId: component }];
}

/** The choices split as the menu lists them. */
function groupsOf(items: readonly SetAreaChoice[]): {
  marked: SetAreaChoice[];
  others: SetAreaChoice[];
} {
  return {
    marked: items.filter(item => item.marked),
    others: items.filter(item => !item.marked),
  };
}

/**
 * What a picker lists: the first components by name, and past them, once the
 * list is cut, the server's matches for what is typed, which match every
 * published component's title.
 */
function usePickerChoices(
  area: RegionArea,
  value: string | undefined,
  open: boolean,
  typed: string
) {
  // The current choice's name and picture, without the list's pictures.
  const current = useSetAreaChoices(area, { selected: value });
  const listed = useSetAreaChoices(area, {
    selected: value,
    pictures: true,
    enabled: open,
  });
  const cut = listed.data?.meta.more === true;
  const search = useSettled(typed);
  const searching = cut && typed.trim() !== "";
  const found = useSetAreaChoices(area, {
    selected: value,
    pictures: true,
    enabled: open && cut && search !== "",
    search,
  });
  const answer = listed.data ?? current.data;
  // The server's matches for exactly what is typed, or nothing until they
  // arrive, so no row claims a match it was not.
  const matches = search === typed.trim() ? found.data : undefined;
  return {
    answer,
    shown: searching ? matches : answer,
    cut,
    // A search above the list: always once it is cut, else past a few rows.
    searchable: cut || (answer?.items.length ?? 0) > SEARCH_ABOVE,
    searching,
    failed: (searching ? found.error : listed.error) !== null,
    definitions: {
      ...current.data?.meta.definitions,
      ...listed.data?.meta.definitions,
      ...found.data?.meta.definitions,
    },
    listedYet: listed.data !== undefined,
  };
}

/** The trigger's facts: described by, and marked invalid with, a refusal. */
function triggerOf(
  id: string,
  disabled: boolean,
  controls: string,
  errorId: string | undefined
) {
  return {
    id,
    disabled,
    controls,
    ...(errorId === undefined ? {} : { describedBy: errorId, invalid: true }),
  };
}

export function SetAreaPicker({
  area,
  id,
  value,
  onChoose,
  disabled,
  usedByOf,
  onCreate,
  errorId,
}: SetAreaPickerProps): JSX.Element {
  const [open, setOpenOnly] = useState(false);
  const [typed, setTyped] = useState("");
  // A search lasts as long as the menu is open.
  const setOpen = (next: boolean) => {
    setOpenOnly(next);
    if (!next) setTyped("");
  };
  const listRoot = useRef<HTMLDivElement>(null);
  const {
    answer,
    shown,
    cut,
    searchable,
    searching,
    failed,
    definitions,
    listedYet,
  } = usePickerChoices(area, value, open, typed);
  const picture = useSetPictures(definitions, listedYet);
  const chosen = answer?.items.find(item => item.id === value);
  const listId = `${id}-list`;
  const label = AREA_LABELS[area];
  const groups = useMemo(() => groupsOf(shown?.items ?? []), [shown]);
  const choose = (next: string) => {
    setOpen(false);
    const component = next === NONE_VALUE ? null : next;
    if (component !== (value ?? null)) onChoose(component);
  };
  return (
    <PictureMenuPopover
      open={open}
      onOpenChange={setOpen}
      listRoot={listRoot}
      trigger={triggerOf(id, disabled, listId, errorId)}
      face={
        <>
          <span className="nx-pb-hf-picture" aria-hidden="true">
            {picture(regionsOf(area, chosen?.id))}
          </span>
          <span className="nx-pb-hf__name">
            {triggerWords(value, chosen, answer === undefined)}
          </span>
        </>
      }
    >
      <Command
        ref={listRoot}
        label={`Components to use as the ${area}`}
        defaultValue={chosen === undefined ? NONE_VALUE : rowValue(chosen)}
        className="nx-pb-hf-choices"
        // A cut list is filtered by the server; a whole one here, by name,
        // which is what each row's value says.
        shouldFilter={!cut}
        filter={(rowValue, query) =>
          rowValue.toLowerCase().includes(query.toLowerCase()) ? 1 : 0
        }
      >
        {searchable ? (
          <CommandInput
            placeholder={`Search ${area}s and components`}
            value={typed}
            onValueChange={setTyped}
          />
        ) : null}
        <CommandList
          id={listId}
          label={`Components to use as the ${area}`}
          className="nx-pb-hf-choices__list"
        >
          <CommandEmpty>No component matches.</CommandEmpty>
          <ChoiceGroups
            area={area}
            groups={groups}
            usedByOf={usedByOf}
            value={value}
            picture={picture}
            onChoose={choose}
          />
          <CreateRow
            area={area}
            onCreate={onCreate}
            close={() => setOpen(false)}
          />
        </CommandList>
        <ListNote
          area={label}
          answer={searching ? shown : answer}
          failed={failed}
          searching={searching}
        />
      </Command>
    </PictureMenuPopover>
  );
}

/** "+ Create a header" (or footer), last, after a separator, where offered. */
function CreateRow({
  area,
  onCreate,
  close,
}: {
  area: RegionArea;
  onCreate: (() => void) | undefined;
  /** Closes the menu first. */
  close: () => void;
}): JSX.Element | null {
  if (onCreate === undefined) return null;
  return (
    <CommandGroup className={PART_APART}>
      <CommandItem
        value={CREATE_VALUE}
        onSelect={() => {
          close();
          onCreate();
        }}
        className="nx-pb-hf-choices__create"
      >
        {area === "header" ? "+ Create a header" : "+ Create a footer"}
      </CommandItem>
    </CommandGroup>
  );
}

/** A row's note: the other sets that use it, if any. */
function noteOf(usedBy: readonly string[]): { note?: string } {
  return usedBy.length === 0 ? {} : { note: alsoUsedByWords(usedBy) };
}

/**
 * The list's choices: the components marked for the area, then "Other
 * components", then "None", each part a group of its own, set apart from
 * the one above it.
 */
function ChoiceGroups({
  area,
  groups,
  usedByOf,
  value,
  picture,
  onChoose: choose,
}: {
  area: RegionArea;
  groups: ReturnType<typeof groupsOf>;
  usedByOf: ((component: string) => readonly string[]) | undefined;
  value: string | undefined;
  picture: (regions: readonly LayoutRegion[]) => ReactNode;
  onChoose: (value: string) => void;
}): JSX.Element {
  return (
    <>
      {/* Groups, not separators, set the parts apart: a list's children
        are options and groups of them. */}
      {groups.marked.length === 0 ? null : (
        <CommandGroup>
          <ChoiceRows
            area={area}
            rows={groups.marked}
            usedByOf={usedByOf}
            value={value}
            picture={picture}
            onChoose={choose}
          />
        </CommandGroup>
      )}
      {groups.others.length === 0 ? null : (
        <CommandGroup
          heading="Other components"
          className={groups.marked.length === 0 ? undefined : PART_APART}
        >
          <ChoiceRows
            area={area}
            rows={groups.others}
            usedByOf={usedByOf}
            value={value}
            picture={picture}
            onChoose={choose}
          />
        </CommandGroup>
      )}
      <CommandGroup className={PART_APART}>
        <OptionRow
          option={{
            value: NONE_VALUE,
            label: "None",
            note: `No ${area} in this header & footer`,
            picture: [],
          }}
          current={value === undefined}
          picture={picture([])}
          onSelect={() => choose(NONE_VALUE)}
        />
      </CommandGroup>
    </>
  );
}

/** A row's value in the list: its name, which the search matches, and id. */
function rowValue(row: SetAreaChoice): string {
  return `${row.title} ${row.id}`;
}

/** What the trigger says: the choice's name, or what stands in for it. */
function triggerWords(
  value: string | undefined,
  chosen: SetAreaChoice | undefined,
  pending: boolean
): string {
  if (value === undefined) return "None";
  if (chosen !== undefined) return chosen.title;
  // A component the author can't read published, or one still on its way.
  return pending ? "Loading…" : "A component you can't see";
}

/** The rows of one group, each with its picture and its check. */
function ChoiceRows({
  area,
  rows,
  usedByOf,
  value,
  picture,
  onChoose,
}: {
  area: RegionArea;
  rows: readonly SetAreaChoice[];
  usedByOf: ((component: string) => readonly string[]) | undefined;
  value: string | undefined;
  picture: (regions: readonly LayoutRegion[]) => ReactNode;
  onChoose: (value: string) => void;
}): JSX.Element {
  return (
    <>
      {rows.map(row => {
        const regions = regionsOf(area, row.id);
        return (
          <OptionRow
            key={row.id}
            // Matched by name in the search; chosen by id below.
            option={{
              value: rowValue(row),
              label: row.title,
              picture: regions,
              ...noteOf(usedByOf?.(row.id) ?? []),
            }}
            current={row.id === value}
            picture={picture(regions)}
            onSelect={() => onChoose(row.id)}
          />
        );
      })}
    </>
  );
}

/** A line under the list: a read that failed, that it is cut, or none marked. */
function ListNote({
  area,
  answer,
  failed,
  searching,
}: {
  area: string;
  answer:
    | {
        readonly items: readonly SetAreaChoice[];
        readonly meta: { readonly more: boolean };
      }
    | undefined;
  failed: boolean;
  /** Whether what is typed is asked of the server. */
  searching: boolean;
}): JSX.Element | null {
  const note = searching
    ? searchNote(answer, failed)
    : listNote(area, answer, failed);
  if (note === null) return null;
  return (
    <p className="nx-pb-hf-choices__note nx-pb-hf-choices__note--below">
      {note}
    </p>
  );
}

/** What a search of the server says while it is on its way, or fails. */
function searchNote(
  answer: { readonly items: readonly SetAreaChoice[] } | undefined,
  failed: boolean
): string | null {
  if (failed) return "Couldn't search the components. Type again to retry.";
  return answer === undefined ? "Searching…" : null;
}

/** The words of {@link ListNote}, or none. */
function listNote(
  area: string,
  answer:
    | {
        readonly items: readonly SetAreaChoice[];
        readonly meta: { readonly more: boolean };
      }
    | undefined,
  failed: boolean
): string | null {
  if (answer === undefined) {
    return failed
      ? "Couldn't load the components. Close this menu and open it again to try again."
      : null;
  }
  if (answer.meta.more) {
    return `Showing the first ${String(MAX_SET_AREA_CHOICES)} components by name.`;
  }
  if (!answer.items.some(item => item.marked)) {
    return `No component is marked “Use as: ${area}” yet, so every published component is listed under Other components.`;
  }
  return null;
}
