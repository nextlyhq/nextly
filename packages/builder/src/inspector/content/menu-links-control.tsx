"use client";

/**
 * A Menu's Links, as the author edits them in Content › Links: one row per
 * link, its sub-links in rows under it, dragged by the handle (or moved with
 * the arrow keys on it) into a new order, opened to edit, and "Add link"
 * below, which opens the site's link picker.
 *
 * Each row's ⋯ holds Edit, Add sub-link, Move into dropdown above,
 * Duplicate and Remove (a sub-link: Move out of dropdown in place of the
 * two that would make a second level). The ⋯ is faded at rest and shown
 * while the row is pointed at, has focus or has its menu open, through the
 * panel's one row-action rule (`field-rows.css`).
 *
 * A picked page's row says where the page stands, from one read of every
 * picked page (`menu-pages.ts`): "Page not found · Pick another page" for
 * one that is gone or that this person can't open, "Not published · hidden
 * on the site" for a draft, "No link · left out of the menu on the site"
 * for a link with nowhere to go (no picked page and no address), and "No
 * label · left out of the menu on the site" for a link with no words to be
 * drawn with (no label, and no picked page's title to stand in), each of
 * which the canvas, drawing what the site draws, leaves out too. Open, a row holds its Label, whose placeholder
 * is the page's title (left empty, the title shows, and follows a rename),
 * its Link, and on a top link to a page "Add its sub-pages", which copies the
 * pages under its address in as sub-links, once.
 *
 * Every change writes the whole list once (`menu-link-edits.ts`), through
 * the block's one write path, so each is one step to undo, and the same
 * `update` a script or an agent makes.
 *
 * A row named by an ask (a page check's item) opens on the panel's
 * "open this item" event, as any list control's item does.
 *
 * @module menu-links-control
 */
import type { MenuLink } from "@nextlyhq/blocks-react";
import { Button, Input } from "@nextlyhq/ui";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Copy,
  CornerDownRight,
  GripVertical,
  ListPlus,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import * as React from "react";

import { useMenuShownHolders } from "../../canvas/hovered-block";
import { RowMenuFrame } from "../../panels/design/block-style-row-menu";
import { DesignMenuItem } from "../../panels/design/design-menu-item";
import { useStoredDraft } from "../../store/stored-draft";
import { OPEN_ITEM_EVENT } from "../asked-setting";
import { FieldRow } from "../field-row";
import type { EditableProp } from "../inspector";

import type { ContentControlProps, SitePage } from "./content-services";
import { LinkGroupField, LinkPicker } from "./link-control";
import { linkGroupOf, type LinkPick } from "./link-group";
import {
  addLinks,
  addSubLinks,
  addSubPages,
  canHoldSubLinks,
  canMoveIntoDropdownAbove,
  drawnOnPage,
  drawsNoWords,
  duplicateLink,
  goesNowhere,
  editLink,
  linksOf,
  moveIntoDropdownAbove,
  moveLink,
  moveOutOfDropdown,
  refKey,
  removeLink,
  subPagesOf,
  type MenuLinkFields,
} from "./menu-link-edits";
import {
  SUB_PAGES_LOOKED_THROUGH,
  usePickedPages,
  walkSitePages,
  type PickedPagesState,
} from "./menu-pages";
import { MenuPanelContext } from "./menu-phone-control";

/** The words this control says, in one place. */
export const MENU_LINKS_WORDS = {
  links: "Links",
  addLink: "Add link",
  edit: "Edit",
  addSubLink: "Add sub-link",
  moveIntoDropdownAbove: "Move into dropdown above",
  moveOutOfDropdown: "Move out of dropdown",
  duplicate: "Duplicate",
  remove: "Remove",
  addSubPages: "Add its sub-pages",
  label: "Label",
  untitled: "Untitled link",
  pageNotFound: "Page not found",
  pickAnother: "Pick another page",
  notPublished: "Not published · hidden on the site",
  noLabel: "No label · left out of the menu on the site",
  writeLabel: "Write a label",
  noLink: "No link · left out of the menu on the site",
  addALink: "Add a link",
  labelFromPage: "Left empty, the page's title is shown.",
  labelNeeded: "Left empty, the link is left out of the menu on the site.",
  page: "Page",
  dropHelp: "Drag to reorder, or press the up and down arrow keys.",
} as const;

/** The item an ask names for "Add link", as a row is named by its id. */
export const ADD_LINK_ITEM = "add-link";

/**
 * What a link's row says of it: its picked page gone or a draft, nowhere
 * to go, or no words to be drawn with, in the page check's order.
 */
type PageStanding =
  | "missing"
  | "unpublished"
  | "unlinked"
  | "unlabelled"
  | undefined;

/** The link's picked page as read: `null` gone, `undefined` unread or none. */
function pickedOf(
  link: MenuLink,
  pages: PickedPagesState
): SitePage | null | undefined {
  if (pages.kind !== "ready") return undefined;
  if (link.entryCollection === undefined || link.entryId === undefined)
    return undefined;
  return pages.pages.get(refKey(link.entryCollection, link.entryId));
}

/**
 * Where a link stands, from one read of every picked page: a typed link's
 * words are known without it, a picked page's only once it is read.
 */
function standingOf(
  link: MenuLink,
  pages: PickedPagesState,
  top: boolean
): PageStanding {
  const page = pickedOf(link, pages);
  if (page === null) return "missing";
  if (page !== undefined && !page.published) return "unpublished";
  // A top link opens its dropdown where a sub-link of it is drawn, as the
  // block draws it (a typed address standing in for a page that's gone
  // included).
  const opensDropdown =
    top &&
    link.children.some(child => drawnOnPage(child, pickedOf(child, pages)));
  if (goesNowhere(link, opensDropdown)) return "unlinked";
  return drawsNoWords(link, page) ? "unlabelled" : undefined;
}

/** The picked page's title, where it was read. */
function pageTitleOf(
  link: MenuLink,
  pages: PickedPagesState
): string | undefined {
  return pickedOf(link, pages)?.title ?? undefined;
}

/** What a row is called: its label, its page's title, or its address. */
function rowTitleOf(link: MenuLink, pages: PickedPagesState): string {
  if (link.label !== "") return link.label;
  const title = pageTitleOf(link, pages);
  if (title !== undefined && title !== "") return title;
  if (link.href !== undefined) return link.href;
  return MENU_LINKS_WORDS.untitled;
}

/** The fields a pick sets on a link. */
function fieldsOfPick(pick: LinkPick): MenuLinkFields {
  return pick.kind === "entry"
    ? { entryCollection: pick.collection, entryId: pick.id }
    : { href: pick.href };
}

/** A link's own fields as the link control reads them, each a prop. */
function linkPropsOf(
  schema: EditableProp["schema"],
  link: MenuLink
): EditableProp[] {
  const item = schema.item;
  const fields =
    typeof item === "object" && item !== null && !Array.isArray(item)
      ? Object.entries(item as Record<string, EditableProp["schema"]>)
      : [];
  return fields
    .filter(([name]) => name !== "label" && name !== "children")
    .map(([name, field]) => ({
      name,
      schema: field,
      value: (link as unknown as Record<string, unknown>)[name],
      supported: true,
      options: Array.isArray(field.options)
        ? field.options.filter(
            (option): option is string => typeof option === "string"
          )
        : [],
      offered: true,
      readOnly: false,
    }));
}

/** A label box that commits its draft on blur and on Enter. */
function LabelInput({
  id,
  value,
  placeholder,
  disabled,
  describedBy,
  onCommit,
}: {
  id: string;
  value: string;
  placeholder: string | undefined;
  disabled: boolean;
  describedBy: string;
  onCommit: (next: string) => void;
}): React.JSX.Element {
  const [draft, setDraft] = useStoredDraft(value);
  const send = () => {
    if (draft.trim() !== value) onCommit(draft);
  };
  return (
    <Input
      id={id}
      value={draft}
      disabled={disabled}
      aria-describedby={describedBy}
      {...(placeholder === undefined ? {} : { placeholder })}
      onChange={event => setDraft(event.target.value)}
      onBlur={send}
      onKeyDown={event => {
        if (event.key === "Enter") {
          event.preventDefault();
          send();
        }
      }}
    />
  );
}

/** What every row is handed by the list. */
interface RowShared {
  readonly controlId: string;
  readonly schema: EditableProp["schema"];
  readonly links: readonly MenuLink[];
  readonly pages: PickedPagesState;
  readonly disabled: boolean;
  readonly services: ContentControlProps["services"];
  readonly open: string | null;
  readonly setOpen: (id: string | null) => void;
  readonly picking: string | null;
  readonly setPicking: (id: string | null) => void;
  readonly dragged: string | null;
  readonly setDragged: (id: string | null) => void;
  readonly write: (next: unknown[]) => void;
  readonly latest: () => unknown;
  readonly say: (words: string) => void;
  readonly grips: React.MutableRefObject<Map<string, HTMLButtonElement>>;
}

/** One link's row, and under a top link the rows of its sub-links. */
function LinkRow({
  link,
  parent,
  index,
  count,
  shared,
}: {
  link: MenuLink;
  /** The top link it sits under, for a sub-link. */
  parent: MenuLink | undefined;
  index: number;
  count: number;
  shared: RowShared;
}): React.JSX.Element {
  const { links, pages, disabled, open, setOpen, write, latest, say } = shared;
  const row = React.useRef<HTMLLIElement>(null);
  const editor = `${shared.controlId}-${link.id}-editor`;
  const title = rowTitleOf(link, pages);
  const standing = standingOf(link, pages, parent === undefined);
  const isOpen = open === link.id;
  const [menuOpen, setMenuOpen] = React.useState(false);
  const top = parent === undefined;

  // An ask naming this row opens it, as a page check's item does.
  React.useEffect(() => {
    const element = row.current;
    if (element === null) return;
    const opened = (): void => setOpen(link.id);
    element.addEventListener(OPEN_ITEM_EVENT, opened);
    return () => element.removeEventListener(OPEN_ITEM_EVENT, opened);
  }, [link.id, setOpen]);

  const move = (to: number, focus: boolean): void => {
    if (to < 0 || to >= count || to === index) return;
    write(moveLink(latest(), link.id, to));
    say(`${title} moved to position ${String(to + 1)} of ${String(count)}.`);
    if (focus)
      requestAnimationFrame(() => shared.grips.current.get(link.id)?.focus());
  };

  return (
    <li
      ref={row}
      className="nx-form-fields__row nx-menu-links__row"
      data-setting-item={link.id}
      data-open={isOpen ? "" : undefined}
      data-dragged={shared.dragged === link.id ? "" : undefined}
      onDragOver={event => {
        if (shared.dragged === null) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }}
      onDrop={event => {
        event.preventDefault();
        event.stopPropagation();
        const from = shared.dragged;
        shared.setDragged(null);
        if (from === null || from === link.id) return;
        // Only among its own siblings: a drag never changes a link's level.
        const siblings = parent?.children ?? links;
        if (!siblings.some(each => each.id === from)) return;
        write(moveLink(latest(), from, index));
      }}
    >
      <div className="nx-form-fields__head nx-menu-links__head">
        <button
          ref={element => {
            if (element === null) shared.grips.current.delete(link.id);
            else shared.grips.current.set(link.id, element);
          }}
          type="button"
          className="nx-form-fields__grip"
          draggable={!disabled}
          disabled={disabled}
          aria-label={`Move ${title}`}
          aria-describedby={`${shared.controlId}-grip-help`}
          onDragStart={event => {
            event.stopPropagation();
            shared.setDragged(link.id);
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", link.id);
          }}
          onDragEnd={() => shared.setDragged(null)}
          onKeyDown={event => {
            if (event.key === "ArrowUp") {
              event.preventDefault();
              move(index - 1, true);
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              move(index + 1, true);
            }
          }}
        >
          <GripVertical aria-hidden="true" />
        </button>
        <button
          type="button"
          className="nx-form-fields__title"
          aria-expanded={isOpen}
          aria-controls={editor}
          onClick={() => setOpen(isOpen ? null : link.id)}
        >
          <span className="nx-form-fields__label">{title}</span>
          {/* Cut short where it is long (`menu-links.css`), so the whole
              address is its tooltip. */}
          <span
            className="nx-form-fields__type"
            {...(link.entryId === undefined && link.href !== undefined
              ? { title: link.href }
              : {})}
          >
            {link.entryId !== undefined
              ? MENU_LINKS_WORDS.page
              : (link.href ?? "")}
          </span>
        </button>
        <LinkPicker
          open={shared.picking === link.id}
          onOpenChange={next => shared.setPicking(next ? link.id : null)}
          label="Sub-link"
          find={shared.services?.findLinkTargets}
          byReference
          // Opened from the row's ⋯, so focus goes back to the row.
          returnFocusTo={() => shared.grips.current.get(link.id)}
          onPick={pick => {
            write(addSubLinks(latest(), link.id, [fieldsOfPick(pick)]));
            say("Sub-link added.");
          }}
        >
          <span className="nx-menu-links__anchor" />
        </LinkPicker>
        {disabled ? null : (
          <RowMenuFrame name={title} open={menuOpen} onOpenChange={setMenuOpen}>
            {handOff => (
              <>
                <DesignMenuItem
                  icon={Pencil}
                  onSelect={handOff(() => setOpen(link.id))}
                >
                  {MENU_LINKS_WORDS.edit}
                </DesignMenuItem>
                {top ? (
                  <DesignMenuItem
                    icon={ListPlus}
                    onSelect={handOff(() => shared.setPicking(link.id))}
                  >
                    {MENU_LINKS_WORDS.addSubLink}
                  </DesignMenuItem>
                ) : null}
                {top && canMoveIntoDropdownAbove(links, link.id) ? (
                  <DesignMenuItem
                    icon={ArrowUpFromLine}
                    onSelect={() =>
                      write(moveIntoDropdownAbove(latest(), link.id))
                    }
                  >
                    {MENU_LINKS_WORDS.moveIntoDropdownAbove}
                  </DesignMenuItem>
                ) : null}
                {top ? null : (
                  <DesignMenuItem
                    icon={ArrowDownToLine}
                    onSelect={() => write(moveOutOfDropdown(latest(), link.id))}
                  >
                    {MENU_LINKS_WORDS.moveOutOfDropdown}
                  </DesignMenuItem>
                )}
                <DesignMenuItem
                  icon={Copy}
                  onSelect={() => write(duplicateLink(latest(), link.id))}
                >
                  {MENU_LINKS_WORDS.duplicate}
                </DesignMenuItem>
                <DesignMenuItem
                  icon={Trash2}
                  danger
                  onSelect={() => {
                    write(removeLink(latest(), link.id));
                    say(`${title} removed.`);
                  }}
                >
                  {MENU_LINKS_WORDS.remove}
                </DesignMenuItem>
              </>
            )}
          </RowMenuFrame>
        )}
      </div>
      <Standing
        standing={standing}
        onOpenRow={() => setOpen(link.id)}
        rowId={link.id}
      />
      {isOpen ? (
        <div id={editor}>
          <LinkEditor link={link} top={top} shared={shared} />
        </div>
      ) : null}
      {top && link.children.length > 0 ? (
        <ol
          className="nx-form-fields__rows nx-menu-links__sub"
          aria-label={`In ${title}`}
        >
          {link.children.map((child, at) => (
            <LinkRow
              key={child.id}
              link={child}
              parent={link}
              index={at}
              count={link.children.length}
              shared={shared}
            />
          ))}
        </ol>
      ) : null}
    </li>
  );
}

/**
 * What a row says of its link: its picked page gone, or a draft, nowhere to
 * go, or no words to be drawn with. All but a draft end with the fix, which
 * opens the row.
 */
function Standing({
  standing,
  onOpenRow,
  rowId,
}: {
  standing: PageStanding;
  onOpenRow: () => void;
  rowId: string;
}): React.JSX.Element | null {
  if (standing === undefined) return null;
  if (standing === "unpublished") {
    return (
      <p className="nx-menu-links__standing" data-standing={standing}>
        {MENU_LINKS_WORDS.notPublished}
      </p>
    );
  }
  const [said, fix] = {
    missing: [MENU_LINKS_WORDS.pageNotFound, MENU_LINKS_WORDS.pickAnother],
    unlinked: [MENU_LINKS_WORDS.noLink, MENU_LINKS_WORDS.addALink],
    unlabelled: [MENU_LINKS_WORDS.noLabel, MENU_LINKS_WORDS.writeLabel],
  }[standing];
  return (
    <p className="nx-menu-links__standing" data-standing={standing}>
      {said}
      <span aria-hidden="true"> · </span>
      <button
        type="button"
        className="nx-menu-links__pick-another"
        data-row={rowId}
        onClick={onOpenRow}
      >
        {fix}
      </button>
    </p>
  );
}

/**
 * What "Add its sub-pages" says it did: how many it added, that every one
 * was already there, or that there are none; and, where the site has more
 * pages than were looked through, that only the first were.
 */
function subPagesSaid(
  added: number,
  path: string,
  under: number,
  cut: boolean
): string {
  const done =
    added > 0
      ? `Added ${String(added)} ${added === 1 ? "page" : "pages"} under ${path}.`
      : under > 0
        ? `Every page under ${path} is already here.`
        : `No pages under ${path}.`;
  return cut
    ? `${done} Only the site's first ${String(SUB_PAGES_LOOKED_THROUGH)} pages were looked through.`
    : done;
}

/** An open row: its Label, its Link, and "Add its sub-pages". */
function LinkEditor({
  link,
  top,
  shared,
}: {
  link: MenuLink;
  top: boolean;
  shared: RowShared;
}): React.JSX.Element {
  const { disabled, write, latest, say, pages, services, links } = shared;
  const labelId = `${shared.controlId}-${link.id}-label`;
  const hintId = `${labelId}-hint`;
  const title = pageTitleOf(link, pages);
  const props = linkPropsOf(shared.schema, link);
  const group = linkGroupOf(props);
  const page =
    pages.kind === "ready" &&
    link.entryCollection !== undefined &&
    link.entryId !== undefined
      ? pages.pages.get(refKey(link.entryCollection, link.entryId))
      : undefined;
  const [finding, setFinding] = React.useState(false);
  const find = services?.findSitePages;
  const offersSubPages =
    top &&
    canHoldSubLinks(links, link.id) &&
    find !== undefined &&
    typeof page?.path === "string" &&
    page.path !== "/";

  const addUnder = async (): Promise<void> => {
    if (find === undefined || typeof page?.path !== "string") return;
    setFinding(true);
    try {
      const walk = await walkSitePages(find);
      const path = page.path;
      const before = linksOf(latest());
      const next = addSubPages(latest(), link.id, path, walk.pages);
      const added =
        linksOf(next).find(each => each.id === link.id)?.children.length ?? 0;
      const had =
        before.find(each => each.id === link.id)?.children.length ?? 0;
      const count = added - had;
      if (count > 0) write(next);
      say(
        subPagesSaid(count, path, subPagesOf(path, walk.pages).length, walk.cut)
      );
    } catch {
      say("The site's pages couldn't be read. Try again.");
    } finally {
      setFinding(false);
    }
  };

  return (
    <div className="nx-form-fields__editor">
      <FieldRow type="above" label={MENU_LINKS_WORDS.label} htmlFor={labelId}>
        <LabelInput
          id={labelId}
          value={link.label}
          placeholder={title}
          disabled={disabled}
          describedBy={hintId}
          onCommit={label => write(editLink(latest(), link.id, { label }))}
        />
        {/* What an empty label does, by the row's own answer: a picked
            page's title stands in; a typed link, or a page with no title,
            has nothing to stand in, so it is left out. */}
        <p className="nx-inspector__note" id={hintId}>
          {drawsNoWords({ ...link, label: "" }, page)
            ? MENU_LINKS_WORDS.labelNeeded
            : MENU_LINKS_WORDS.labelFromPage}
        </p>
      </FieldRow>
      {group === undefined ? null : (
        <LinkGroupField
          group={group}
          props={props}
          writable={() => !disabled}
          reasonId={labelId}
          services={services}
          byReference
          {...(page === null || page === undefined
            ? {}
            : {
                known: {
                  id: page.id,
                  collection: page.collection,
                  group: page.group ?? page.collection,
                  title: page.title,
                  ...(page.path === undefined ? {} : { path: page.path }),
                },
              })}
          onCommitMany={changes => write(editLink(latest(), link.id, changes))}
        />
      )}
      {offersSubPages ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="nx-form-fields__add"
          disabled={disabled || finding}
          onClick={() => void addUnder()}
        >
          <CornerDownRight aria-hidden="true" />
          {MENU_LINKS_WORDS.addSubPages}
        </Button>
      ) : null}
    </div>
  );
}

/** The Menu's Links: its rows, and "Add link". */
export function MenuLinksControl({
  id,
  prop,
  disabled,
  onCommit,
  services,
}: ContentControlProps): React.JSX.Element {
  const links = React.useMemo(() => linksOf(prop.value), [prop.value]);
  // The list as last written, not as this render drew it: a label's blur
  // commits before a menu action runs, and the action builds on that.
  const stored = React.useRef<unknown>(prop.value);
  stored.current = prop.value;
  // The block's write path as last drawn, and whether the panel is still
  // here: an action that awaits a read ("Add its sub-pages") writes through
  // the newest path, which holds every edit made meanwhile, and nothing once
  // the panel has gone.
  const commit = React.useRef(onCommit);
  commit.current = onCommit;
  const alive = React.useRef(true);
  React.useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const write = React.useCallback(
    (next: unknown[]) => {
      if (!alive.current) return;
      const outcome = commit.current(prop.name, next);
      if (outcome !== null) stored.current = next;
    },
    [prop.name]
  );
  const latest = React.useCallback(() => stored.current, []);
  const refs = React.useMemo(
    () =>
      links
        .flatMap(link => [link, ...link.children])
        .flatMap(link =>
          link.entryCollection === undefined || link.entryId === undefined
            ? []
            : [{ collection: link.entryCollection, id: link.entryId }]
        ),
    [links]
  );
  const pages = usePickedPages(services?.findSitePages, refs);
  const [open, setOpen] = React.useState<string | null>(null);
  // The open row, named with its Menu, for the canvas to show its dropdown
  // open while it is; nothing once the panel goes.
  const shownLink = useMenuShownHolders().link;
  const { nodeId: menu } = React.useContext(MenuPanelContext);
  React.useEffect(() => {
    if (menu === undefined) return;
    shownLink.set(open === null ? null : { menu, link: open });
    return () => {
      if (shownLink.get()?.menu === menu) shownLink.set(null);
    };
  }, [shownLink, open, menu]);
  const [picking, setPicking] = React.useState<string | null>(null);
  const [dragged, setDragged] = React.useState<string | null>(null);
  const [said, setSaid] = React.useState("");
  const grips = React.useRef(new Map<string, HTMLButtonElement>());
  const add = React.useRef<HTMLDivElement>(null);

  // An ask naming "Add link" (the canvas's empty state) opens the picker.
  React.useEffect(() => {
    const element = add.current;
    if (element === null) return;
    const opened = (): void => setPicking(ADD_LINK_ITEM);
    element.addEventListener(OPEN_ITEM_EVENT, opened);
    return () => element.removeEventListener(OPEN_ITEM_EVENT, opened);
  }, []);

  const shared: RowShared = {
    controlId: id,
    schema: prop.schema,
    links,
    pages,
    disabled,
    services,
    open,
    setOpen,
    picking,
    setPicking,
    dragged,
    setDragged,
    write,
    latest,
    say: setSaid,
    grips,
  };

  return (
    <div
      className="nx-form-fields nx-menu-links"
      data-content-control="menu-links"
    >
      {links.length === 0 ? null : (
        <ol
          className="nx-form-fields__rows"
          aria-label={MENU_LINKS_WORDS.links}
        >
          {links.map((link, index) => (
            <LinkRow
              key={link.id}
              link={link}
              parent={undefined}
              index={index}
              count={links.length}
              shared={shared}
            />
          ))}
        </ol>
      )}
      <p className="nx-sr-only" id={`${id}-grip-help`}>
        {MENU_LINKS_WORDS.dropHelp}
      </p>
      <p className="nx-sr-only" role="status" aria-live="polite">
        {said}
      </p>
      <div ref={add} data-setting-item={ADD_LINK_ITEM}>
        <LinkPicker
          open={picking === ADD_LINK_ITEM}
          onOpenChange={next => setPicking(next ? ADD_LINK_ITEM : null)}
          label="Link"
          find={services?.findLinkTargets}
          byReference
          // The button opens and closes it, and takes focus back.
          asTrigger
          onPick={pick => {
            write(addLinks(latest(), [fieldsOfPick(pick)]));
            setSaid("Link added.");
          }}
        >
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="nx-form-fields__add"
            disabled={disabled}
          >
            <Plus aria-hidden="true" />
            {MENU_LINKS_WORDS.addLink}
          </Button>
        </LinkPicker>
      </div>
    </div>
  );
}
