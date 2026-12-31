"use client";

/**
 * The page's "Header" and "Footer" rows: each a menu with pictures, reading
 * "Site default" until changed, listing the site's other headers (or
 * footers) and "None". And the same list behind the canvas's "Use another
 * header on this page", so both places offer one choice and write it the
 * same way.
 *
 * Presentational over the pure view (`page-parts-view.ts`): what each row
 * offers and what a choice writes are answered there. The site's headers
 * (or footers) are the published components marked "Use as" for the part,
 * read as the author; their pictures are read once a menu first opens.
 *
 * @module admin/page-part-rows
 */
import type { PagePart } from "@nextlyhq/blocks-engine";
import { PAGE_PART_WORDS } from "@nextlyhq/builder";
import { BuilderPopoverContent } from "@nextlyhq/builder/shell";
import {
  Button,
  Command,
  CommandList,
  CommandSeparator,
  Label,
  Popover,
  PopoverTrigger,
} from "@nextlyhq/ui";
import { ChevronDown } from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode,
  type RefObject,
} from "react";

import type { LayoutChoicesResponse } from "../layout-choices-contract";

import { OptionRow, PictureMenuPopover } from "./header-footer-menu";
import { useSetPictures } from "./header-footer-pictures";
import { useAreaComponents } from "./layout-area-client";
import {
  PART_NONE,
  PART_SITE_DEFAULT,
  partRowView,
  partsWriteFor,
  type PartOption,
  type PartRowView,
  type PartsWrite,
  type StoredPageParts,
} from "./page-parts-view";

/** The parts, in the order their rows are drawn. */
const PARTS: readonly PagePart[] = ["header", "footer"];

/** A row's label: "Header", "Footer". */
const ROW_LABELS: Readonly<Record<PagePart, string>> = {
  header: PAGE_PART_WORDS.header,
  footer: PAGE_PART_WORDS.footer,
};

/** What a menu over one part needs: its view, its pictures and its choice. */
export interface PartMenu {
  readonly view: PartRowView | undefined;
  /** An option's picture, drawn from the published definitions read. */
  readonly picture: (option: PartOption) => ReactNode;
  /** Ask for every listed option's picture: the menu has opened. */
  readonly opened: () => void;
  /** Write the choice of `value` into the page's form. */
  readonly choose: (value: string) => void;
}

/**
 * One part's menu over the page's stored values and the choices read: the
 * row's view, the pictures, and the write of a choice. `write` stores the six
 * values a choice gives the page, together.
 */
export function usePartMenu(
  part: PagePart,
  stored: StoredPageParts,
  choices: LayoutChoicesResponse | undefined,
  write: (next: PartsWrite) => void,
  /**
   * Whether `choices` is the last answer, held while the one for a new
   * choice is on its way: it knows nothing yet of what was just chosen.
   */
  stale = false
): PartMenu {
  const [wanted, setWanted] = useState(false);
  const opened = useCallback(() => setWanted(true), []);
  const list = useAreaComponents(part);
  const withPictures = useAreaComponents(part, {
    enabled: wanted,
    pictures: true,
  });
  const listed = (withPictures.data ?? list.data)?.items;
  const view = useMemo(() => {
    if (choices === undefined) return undefined;
    const drawn = partRowView(part, stored, choices, listed ?? []);
    // A held answer can't tell whether what was just chosen is published, so
    // it says nothing of it until the new one arrives.
    return stale ? { ...drawn, why: undefined } : drawn;
  }, [part, stored, choices, listed, stale]);
  // The pictures of the site default and the page's own choice come with the
  // choices read; the list's, once the menu has opened.
  const definitions = useMemo(
    () => ({
      ...choices?.meta.regionDefinitions,
      ...withPictures.data?.meta.definitions,
    }),
    [choices, withPictures.data]
  );
  const draw = useSetPictures(
    definitions,
    withPictures.data !== undefined || withPictures.error !== null
  );
  return {
    view,
    picture: option => draw(option.picture),
    opened,
    choose: value => {
      if (choices === undefined || view === undefined || value === view.value) {
        return;
      }
      write(partsWriteFor(part, value, stored, choices));
    },
  };
}

/**
 * The open list: "Site default", a separator, the site's other headers (or
 * footers), then "None" after another, each with its picture and the current
 * one checked.
 */
function PartList({
  part,
  menu,
  listId,
  listRef,
  onChosen,
}: {
  part: PagePart;
  menu: PartMenu;
  listId: string;
  listRef: RefObject<HTMLDivElement | null>;
  onChosen: () => void;
}): JSX.Element | null {
  const { view } = menu;
  if (view === undefined) return null;
  const label =
    part === "header" ? "Headers for this page" : "Footers for this page";
  return (
    <Command
      ref={listRef}
      shouldFilter={false}
      label={label}
      defaultValue={view.value}
      className="nx-pb-hf-choices"
    >
      <CommandList id={listId} label={label} className="nx-pb-hf-choices__list">
        {view.options.map(option => (
          <Fragment key={option.value}>
            {option.value === PART_NONE ? (
              <CommandSeparator className="my-1" />
            ) : null}
            <OptionRow
              option={option}
              current={option.value === view.value}
              picture={menu.picture(option)}
              onSelect={() => {
                onChosen();
                menu.choose(option.value);
              }}
            />
            {option.value === PART_SITE_DEFAULT && view.options.length > 2 ? (
              <CommandSeparator className="my-1" />
            ) : null}
          </Fragment>
        ))}
      </CommandList>
    </Command>
  );
}

/** One row: its label, the menu showing the current choice, and its line. */
function PartRow({
  part,
  menu,
  disabled,
  pending,
}: {
  part: PagePart;
  menu: PartMenu;
  disabled: boolean;
  pending: boolean;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const listRoot = useRef<HTMLDivElement>(null);
  const id = useId();
  const whyId = `${id}-why`;
  const { view, opened } = menu;
  useEffect(() => {
    if (open) opened();
  }, [open, opened]);
  const current = view?.options.find(option => option.value === view.value);
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-page-part={part}>
      <Label htmlFor={id}>{ROW_LABELS[part]}</Label>
      <PictureMenuPopover
        open={open}
        onOpenChange={setOpen}
        listRoot={listRoot}
        trigger={{
          id,
          disabled: disabled || pending || view?.readOnly === true,
          controls: `${id}-list`,
          ...(view?.why === undefined ? {} : { describedBy: whyId }),
        }}
        face={<RowFace current={current} pending={pending} menu={menu} />}
      >
        <PartList
          part={part}
          menu={menu}
          listId={`${id}-list`}
          listRef={listRoot}
          onChosen={() => setOpen(false)}
        />
      </PictureMenuPopover>
      {view?.why === undefined ? null : (
        <p id={whyId} className="text-xs text-muted-foreground">
          {view.why}
        </p>
      )}
    </div>
  );
}

/** The trigger's face: the current choice's picture and name. */
function RowFace({
  current,
  pending,
  menu,
}: {
  current: PartOption | undefined;
  pending: boolean;
  menu: PartMenu;
}): JSX.Element {
  if (current === undefined) {
    return (
      <span className="min-w-0 truncate text-muted-foreground">
        {pending ? "Loading…" : PAGE_PART_WORDS.siteDefault}
      </span>
    );
  }
  return (
    <>
      <span className="nx-pb-hf-picture" aria-hidden="true">
        {menu.picture(current)}
      </span>
      <span data-slot="hf-name" className="min-w-0 flex-1 truncate text-left">
        {current.label}
      </span>
    </>
  );
}

/**
 * The page's Header and Footer rows, over its stored values and the choices
 * read. `write` stores what a choice gives the page.
 */
export function PagePartRows({
  stored,
  choices,
  pending,
  stale,
  failed,
  refused,
  disabled,
  write,
}: {
  stored: StoredPageParts;
  choices: LayoutChoicesResponse | undefined;
  /** Whether the choices are still on their way. */
  pending: boolean;
  /** Whether `choices` is the last answer, held while a new one is asked. */
  stale: boolean;
  /** Where the choices could not be read: a way to ask again. */
  failed: (() => void) | undefined;
  /** The server's reason a save was refused for the page's header or footer. */
  refused: string | undefined;
  disabled: boolean;
  write: (next: PartsWrite) => void;
}): JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-slot="page-parts">
      {PARTS.map(part => (
        <PartRowOf
          key={part}
          part={part}
          stored={stored}
          choices={choices}
          pending={pending}
          stale={stale}
          disabled={disabled || failed !== undefined}
          write={write}
        />
      ))}
      {failed === undefined ? null : (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          Couldn&apos;t load headers and footers
          <Button type="button" variant="ghost" size="sm" onClick={failed}>
            Try again
          </Button>
        </p>
      )}
      {refused === undefined ? null : (
        <p role="alert" className="text-xs text-destructive">
          {refused}
        </p>
      )}
    </div>
  );
}

function PartRowOf({
  part,
  stored,
  choices,
  pending,
  stale,
  disabled,
  write,
}: {
  part: PagePart;
  stored: StoredPageParts;
  choices: LayoutChoicesResponse | undefined;
  pending: boolean;
  stale: boolean;
  disabled: boolean;
  write: (next: PartsWrite) => void;
}): JSX.Element {
  const menu = usePartMenu(part, stored, choices, write, stale);
  return (
    <PartRow part={part} menu={menu} disabled={disabled} pending={pending} />
  );
}

/**
 * "Use another header on this page" (or footer), on the card of a header
 * selected on the canvas: the same list as the page's Header row, writing
 * the same values, so the row shows what was chosen here.
 */
export function UseAnotherPart({
  part,
  menu,
}: {
  part: PagePart;
  menu: PartMenu;
}): JSX.Element | null {
  const [open, setOpen] = useState(false);
  const listRoot = useRef<HTMLDivElement>(null);
  const listId = useId();
  const { opened, view } = menu;
  useEffect(() => {
    if (open) opened();
  }, [open, opened]);
  if (view === undefined || view.readOnly) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-haspopup="listbox"
          aria-expanded={open}
        >
          {part === "header"
            ? PAGE_PART_WORDS.useAnotherHeader
            : PAGE_PART_WORDS.useAnotherFooter}
          <ChevronDown
            aria-hidden="true"
            className="nx-pb-use-component__chevron"
          />
        </Button>
      </PopoverTrigger>
      <BuilderPopoverContent
        align="start"
        className="nx-builder-tokens nx-pb-use-component__popover"
        onOpenAutoFocus={event => {
          // Into the list, so the arrow keys move through it at once.
          event.preventDefault();
          listRoot.current?.focus();
        }}
      >
        <PartList
          part={part}
          menu={menu}
          listId={listId}
          listRef={listRoot}
          onChosen={() => setOpen(false)}
        />
      </BuilderPopoverContent>
    </Popover>
  );
}
