"use client";

/**
 * LanguagesButton: the one way from a document into its other languages.
 *
 * A button beside History that counts the translations needing work, and its menu: every
 * language's status in one line with the way to translate it, publishing the other languages,
 * and managing the site's. Everything it says and leads to is passed in, so any bar can draw it.
 *
 * Draws nothing without a model, which a site with fewer than two languages never has.
 *
 * @module components/features/languages-menu/LanguagesButton
 */

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
} from "@nextlyhq/ui";
import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type ReactNode,
  type RefObject,
} from "react";

import { ToolbarLabel } from "@admin/components/features/entries/EntryForm/toolbar-density";
import { StageShape } from "@admin/components/features/entries/review/StageShape";
import type { LanguageReviewStage } from "@admin/components/features/entries/review/useLanguageReviewStages";
import { ChevronDown, Globe } from "@admin/components/icons";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";

import {
  needWorkWords,
  statusParts,
  type LanguageRow,
  type LanguagesMenuModel,
} from "./languages-menu-model";
import { useLocaleMayChange } from "./useLocaleMayChange";

export interface LanguagesButtonProps {
  /** What the menu says; null draws nothing. */
  model: LanguagesMenuModel | null;
  /** The collection or Single the document belongs to, whose rows are judged. */
  scopeSlug: string;
  /** Where a language other than the default is translated. */
  translateHref: (code: string) => string;
  /** The editor, which edits the default language. */
  editHref: string;
  /**
   * The language on screen. Its row says so, in place of a link to where the person already is.
   */
  currentLanguage?: string | undefined;
  /**
   * Each language's stage in the workflow that holds the document's publishing, by its code.
   * Absent where none does, and without an entry for a language standing in no stage.
   */
  stages?: Readonly<Record<string, LanguageReviewStage>> | undefined;
  /**
   * Why no other language can be opened at this moment, said above the languages. Each row then
   * keeps its status and leads nowhere. Absent, nothing holds them.
   */
  heldReason?: string | undefined;
  /** Opens the choice of which languages to publish. Absent where the person may not publish. */
  onPublishOthers?: (() => void) | undefined;
  /**
   * Whether the person may change the language on screen now, which its row's own word says
   * ("Editing" or "Viewing"). Every other row is worded by what the server answers about its own
   * language.
   */
  canEdit?: boolean;
  /** Whether the person may manage the site's languages. */
  canManageLanguages: boolean;
  /** Whether the bar is too narrow for the button's word, which it then only speaks. */
  iconOnly?: boolean;
}

const ROW_CLASS = "items-center gap-3 px-2.5 py-2";

/**
 * A site whose languages the menu still shows all of at once. Past it the menu opens a field
 * that narrows the rows to the languages named by what was typed, so a row of many is found
 * without the menu reaching past its frame.
 */
const LANGUAGES_SHOWN_UNTIL_FILTER = 8;

/** The dot between a line's parts for the eye, and the comma where it is spoken. */
function PartBreak(): JSX.Element {
  return (
    <>
      <span aria-hidden="true"> · </span>
      <span className="sr-only">, </span>
    </>
  );
}

/**
 * A row's line: its parts set apart by a dot for the eye, and by a comma where it is spoken,
 * then its stage in a workflow, where one holds it.
 */
function StatusLine({
  parts,
  stage,
}: {
  parts: string[];
  stage: LanguageReviewStage | undefined;
}): JSX.Element | null {
  if (parts.length === 0 && stage === undefined) return null;
  return (
    <>
      <span className="sr-only">, </span>
      <span className="block text-xs text-muted-foreground">
        {parts.map((part, index) => (
          <Fragment key={`${index} ${part}`}>
            {index === 0 ? null : <PartBreak />}
            {part}
          </Fragment>
        ))}
        {stage === undefined ? null : (
          <>
            {parts.length === 0 ? null : <PartBreak />}
            {/* Words with the shape of the stage's kind, so it never rests on
                colour, and plain text, never a control. */}
            <span data-review-stage={stage.label}>
              <StageShape shape={stage.shape} label={stage.label} />
            </span>
          </>
        )}
      </span>
    </>
  );
}

/** One language: its name and line, and what choosing the row does. */
function RowContent({
  row,
  stage,
  canEdit,
  onScreen = false,
  action = null,
}: {
  row: LanguageRow;
  /** Its stage in a workflow, said after its status. */
  stage: LanguageReviewStage | undefined;
  canEdit: boolean;
  /** Whether it is the language on screen. */
  onScreen?: boolean;
  action?: ReactNode;
}): JSX.Element {
  return (
    <>
      {/* The hidden commas keep the parts apart where the row is spoken as one name. */}
      <span className="min-w-0 flex-1">
        <bdi {...row.nameAttributes} className="break-words">
          {row.name}
        </bdi>
        {row.isDefault ? (
          <>
            <span className="sr-only">,</span>{" "}
            <span className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
              default
            </span>
          </>
        ) : null}
        <StatusLine parts={statusParts(row, onScreen, canEdit)} stage={stage} />
        {action === null ? null : <span className="sr-only">, </span>}
      </span>
      {action}
    </>
  );
}

/**
 * What choosing a language's row does there, as the server answers about that language: "Edit"
 * on the default one and "Translate" on another the person may change, "Open" on one they may
 * only read, and on one with no answer in hand opened, never promised to be changed.
 */
function actionWord(
  { isDefault }: LanguageRow,
  mayChange: boolean | undefined
): string {
  if (mayChange !== true) return "Open";
  return isDefault ? "Edit" : "Translate";
}

/** The field that narrows the rows to the languages named by what was typed. */
function LanguagesFilter({
  value,
  onFilter,
  rowsRef,
}: {
  value: string;
  onFilter: (next: string) => void;
  /** The group holding the rows, which the field hands the keyboard to. */
  rowsRef: RefObject<HTMLDivElement | null>;
}): JSX.Element {
  const fieldRef = useRef<HTMLInputElement>(null);
  // The field is where the menu opens on a site whose languages it narrows:
  // whoever opened it starts typing, without having to find it first. A menu
  // holds its keys to its rows, so nothing else can place this focus.
  useEffect(() => {
    fieldRef.current?.focus();
  }, []); /** Puts the keyboard on a row, where the menu's own arrows take it from. */
  const focusRow = (at: "first" | "last"): void => {
    const rows = rowsRef.current?.querySelectorAll<HTMLElement>(
      '[role="menuitem"]:not([aria-disabled="true"])'
    );
    const row = at === "first" ? rows?.[0] : rows?.[rows.length - 1];
    row?.focus();
  };
  return (
    <div className="p-1.5">
      <Input
        ref={fieldRef}
        type="search"
        aria-label="Filter languages"
        placeholder="Filter languages…"
        className="h-8 text-xs"
        value={value}
        onChange={event => onFilter(event.target.value)}
        onKeyDown={event => {
          if (event.key.length === 1) {
            // Characters feed the field, not the menu's typeahead.
            event.stopPropagation();
          } else if (event.key === "ArrowDown") {
            // The menu's arrows move between rows only, so the field hands
            // the keyboard to the rows itself.
            event.preventDefault();
            focusRow("first");
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            focusRow("last");
          }
        }}
      />
    </div>
  );
}

/** The rows a filter leaves: those whose name or code holds what was typed, case apart. */
function filteredRows(rows: LanguageRow[], filter: string): LanguageRow[] {
  const needle = filter.trim().toLocaleLowerCase();
  if (needle === "") return rows;
  return rows.filter(
    row =>
      row.name.toLocaleLowerCase().includes(needle) ||
      row.code.toLocaleLowerCase().includes(needle)
  );
}

/** A language's row: the way to it, or a note that it is the one on screen. */
function LanguageMenuRow({
  row,
  stage,
  href,
  scopeSlug,
  canEdit,
  current,
  heldBy,
}: {
  row: LanguageRow;
  stage: LanguageReviewStage | undefined;
  href: string;
  scopeSlug: string;
  canEdit: boolean;
  current: boolean;
  /** The sentence saying why no other language can be opened now; undefined where one can. */
  heldBy: string | undefined;
}): JSX.Element {
  // The row is mounted only while its menu is open, and asks only where it
  // offers its language: a row that leads nowhere says nothing about changing.
  const access = useLocaleMayChange({
    scopeSlug,
    locale: row.isDefault ? undefined : row.code,
    enabled: heldBy === undefined && !current,
  });
  if (heldBy !== undefined && !current) {
    // Reached by keyboard still, so its status is heard, with the reason above it.
    return (
      <DropdownMenuItem
        aria-disabled="true"
        // Heard on the row, which is where the keyboard is.
        aria-describedby={heldBy}
        className={ROW_CLASS}
        onSelect={event => event.preventDefault()}
      >
        <RowContent row={row} stage={stage} canEdit={canEdit} />
      </DropdownMenuItem>
    );
  }
  if (current) {
    // A row the keyboard reaches like the others, so its status is heard too. Choosing it closes
    // the menu, back to the document it names.
    return (
      <DropdownMenuItem aria-current="true" className={ROW_CLASS}>
        <RowContent row={row} stage={stage} canEdit={canEdit} onScreen />
      </DropdownMenuItem>
    );
  }
  if (access?.read === false) {
    // A rule refuses reading this language: no way there, since the editor's
    // route would refuse it too. Reached by keyboard still, so its status and
    // the reason it leads nowhere are heard.
    return (
      <DropdownMenuItem
        aria-disabled="true"
        className={ROW_CLASS}
        onSelect={event => event.preventDefault()}
      >
        <RowContent
          row={row}
          stage={stage}
          canEdit={canEdit}
          action={
            <span className="inline-flex h-8 shrink-0 items-center px-3 text-sm text-muted-foreground">
              No access
            </span>
          }
        />
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuItem asChild className={ROW_CLASS}>
      <Link href={href}>
        <RowContent
          row={row}
          stage={stage}
          canEdit={canEdit}
          action={
            <span className="inline-flex h-8 shrink-0 items-center rounded-md border border-border bg-background px-3 text-sm font-medium">
              {actionWord(row, access?.update)}
            </span>
          }
        />
      </Link>
    </DropdownMenuItem>
  );
}

/** How many translations need work, drawn as a number and spoken in words; nothing at none. */
function NeedWorkCount({ count }: { count: number }): JSX.Element | null {
  if (count === 0) return null;
  return (
    <>
      <span className="sr-only">{`, ${needWorkWords(count)}`}</span>
      <span
        aria-hidden="true"
        className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full border border-border bg-background px-1 text-[11px] font-semibold leading-none tabular-nums text-foreground"
      >
        {count}
      </span>
    </>
  );
}

/** What the menu does beyond opening a language, where the person may do any of it. */
function MenuActions({
  onPublishOthers,
  canManageLanguages,
}: Pick<
  LanguagesButtonProps,
  "onPublishOthers" | "canManageLanguages"
>): JSX.Element | null {
  if (onPublishOthers === undefined && !canManageLanguages) return null;
  return (
    <>
      <DropdownMenuSeparator />
      {onPublishOthers !== undefined ? (
        // Wrapped, so the menu's own event is not passed on.
        <DropdownMenuItem onSelect={() => onPublishOthers()}>
          Publish other languages…
        </DropdownMenuItem>
      ) : null}
      {canManageLanguages ? (
        <DropdownMenuItem asChild>
          <Link href={ROUTES.SETTINGS_LANGUAGES}>Manage languages…</Link>
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

/**
 * What the button that opens the menu shows: its word, or only its icon where
 * room is short. The button itself stays the trigger's own child, which hands
 * it the menu's handlers and ref.
 */
function TriggerContent({
  needWork,
  iconOnly,
}: {
  needWork: number;
  iconOnly: boolean;
}): JSX.Element {
  return (
    <>
      <Globe className="h-4 w-4" aria-hidden="true" />
      {iconOnly ? (
        <span className="sr-only">Languages</span>
      ) : (
        // With History's word beside it, as one cluster.
        <ToolbarLabel priority="cluster-with-languages">Languages</ToolbarLabel>
      )}
      <NeedWorkCount count={needWork} />
      {iconOnly ? null : <ChevronDown className="h-4 w-4" aria-hidden="true" />}
    </>
  );
}

/** The languages the filter keeps, or what is said where it keeps none. */
function LanguageRows({
  rows,
  filter,
  rowsRef,
  reasonId,
  heldReason,
  stages,
  editHref,
  translateHref,
  scopeSlug,
  currentLanguage,
  canEdit,
}: Pick<
  LanguagesButtonProps,
  | "heldReason"
  | "stages"
  | "editHref"
  | "translateHref"
  | "scopeSlug"
  | "currentLanguage"
> & {
  rows: LanguageRow[];
  filter: string;
  rowsRef: RefObject<HTMLDivElement | null>;
  reasonId: string;
  canEdit: boolean;
}): JSX.Element {
  const heldBy = heldReason === undefined ? undefined : reasonId;
  return (
    // Described by the reason, which the keyboard does not stop on by itself.
    <DropdownMenuGroup
      ref={rowsRef}
      aria-label="Languages"
      {...(heldBy === undefined ? {} : { "aria-describedby": heldBy })}
    >
      {rows.map(row => (
        <LanguageMenuRow
          key={row.code}
          row={row}
          stage={stages?.[row.code]}
          href={row.isDefault ? editHref : translateHref(row.code)}
          scopeSlug={scopeSlug}
          current={row.code === currentLanguage}
          canEdit={canEdit}
          heldBy={heldBy}
        />
      ))}
      {rows.length === 0 ? (
        // Said where the languages are, so a filter that kept nothing is
        // heard, and not read as the menu having failed.
        <DropdownMenuLabel className="px-2.5 py-2 text-xs font-normal text-muted-foreground">
          {`No language matches "${filter}".`}
        </DropdownMenuLabel>
      ) : null}
    </DropdownMenuGroup>
  );
}

/** The document's Languages button and its menu. */
export function LanguagesButton({
  model,
  scopeSlug,
  translateHref,
  editHref,
  currentLanguage,
  stages,
  heldReason,
  onPublishOthers,
  canEdit = true,
  canManageLanguages,
  iconOnly = false,
}: LanguagesButtonProps): JSX.Element | null {
  const reasonId = useId();
  const rowsRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState("");
  if (model === null || model.rows.length < 2) return null;
  // Read after the early return, so the state is asked for the same draws the
  // menu exists on, and a filter typed into a closed menu is never held.
  const rows = filteredRows(model.rows, filter);
  const narrows = model.rows.length > LANGUAGES_SHOWN_UNTIL_FILTER;
  return (
    <DropdownMenu
      onOpenChange={open => {
        // The next opening names languages afresh, not whatever was left typed.
        if (!open) setFilter("");
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1.5 data-[state=open]:bg-muted"
          // Named for a pointer once its word has stepped aside for the icon.
          title="Languages"
        >
          <TriggerContent needWork={model.needWork} iconOnly={iconOnly} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={16}
        className="w-[18.75rem] max-w-[calc(100vw-2rem)]"
        onOpenAutoFocus={event => {
          // Where the menu narrows its languages, the field is what opens
          // focused, and the field's own placing of it stands.
          if (narrows) event.preventDefault();
        }}
      >
        {heldReason === undefined ? null : (
          <DropdownMenuLabel
            id={reasonId}
            className="text-xs font-normal text-muted-foreground"
          >
            {heldReason}
          </DropdownMenuLabel>
        )}
        {narrows ? (
          <LanguagesFilter
            value={filter}
            onFilter={setFilter}
            rowsRef={rowsRef}
          />
        ) : null}
        <LanguageRows
          rows={rows}
          filter={filter}
          rowsRef={rowsRef}
          reasonId={reasonId}
          heldReason={heldReason}
          stages={stages}
          editHref={editHref}
          translateHref={translateHref}
          scopeSlug={scopeSlug}
          currentLanguage={currentLanguage}
          canEdit={canEdit}
        />
        <MenuActions
          onPublishOthers={onPublishOthers}
          canManageLanguages={canManageLanguages}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
