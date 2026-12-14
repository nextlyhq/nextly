"use client";

/**
 * The right panel with nothing selected: the open document's own settings,
 * so clicking off every block never leaves a dead panel, and the panel keeps
 * its width, so the canvas never rescales on a click.
 *
 * Every row edits the entry's own form, as typing in Settings would: the
 * page's title in the top bar and the Save button follow at once, and the
 * change is saved with the page's draft. Nothing here is a second copy of a
 * field: the header & footer row is the one picker Settings and the entry
 * page draw, and "All page settings…" opens Settings itself. The search
 * result row is what a plugin that edits SEO draws there (`settings-search`),
 * or, where none does, the builder's own summary.
 *
 * @module admin/editor/page-settings/document-settings-panel
 */
import { isInvisibleText, type DocumentKind } from "@nextlyhq/blocks-engine";
import {
  useDocumentField,
  useDocumentIdentity,
  type DocumentField,
} from "@nextlyhq/plugin-sdk/admin";
import { Badge, Button, Input, Label } from "@nextlyhq/ui";
import { Check, Copy } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useFormState, type Control, type FieldValues } from "react-hook-form";

import {
  HOMEPAGE_BADGE,
  homePageAddressLine,
  OWN_ADDRESS_LABEL,
} from "../../../home-page/words";
import { PAGE_TITLE_WORDS } from "../../../pages-write-contract";
import { useIsHomePage } from "../../home-page-client";
import { PageLayoutPicker } from "../../page-layout";
import {
  CharactersLeft,
  useTitleLimit,
  type TitleLimit,
} from "../shared/title-limit";

import { useSavedAddress, type SettingsAddress } from "./settings-address";
import type { SettingsPlace } from "./settings-place";
import { SearchPlace } from "./settings-search";
import { shareTitle } from "./share-preview";

/** Each document's panel heading, and the way to the rest of its settings. */
export const DOCUMENT_SETTINGS_WORDS: Record<
  DocumentKind,
  { heading: string; all: string }
> = {
  page: { heading: "Page settings", all: "All page settings…" },
  component: { heading: "Component settings", all: "All component settings…" },
  pattern: {
    heading: "Section settings",
    all: "All section settings…",
  },
  template: {
    heading: "Collection template settings",
    all: "All template settings…",
  },
};

/** The page fields the panel edits, by their names on every page's form. */
const TITLE_FIELD = "title";
const SLUG_FIELD = "slug";

export interface DocumentSettingsPanelProps {
  /** Which document is open: a page gets its address, layout and summary. */
  kind: DocumentKind;
  /** What the builder draws of the document itself: a component's fields. */
  own: ReactNode | null;
  /** The entry's form, which the header & footer picker writes through. */
  control: Control<FieldValues>;
  /** Opens Settings on its first tab, where the rest of the fields are. */
  onOpenSettings: () => void;
  /**
   * The page whose saved address the Copy button copies, or null for a
   * page never saved, which has none yet.
   */
  address: SettingsAddress | null;
  /**
   * The Settings place, where a plugin that edits SEO draws the page's
   * search result; null for a document that offers none.
   */
  place: SettingsPlace | null;
  /** How much the page reads, in its place after the search result. */
  pageData?: ReactNode;
}

export function DocumentSettingsPanel({
  kind,
  own,
  control,
  onOpenSettings,
  address,
  place,
  pageData = null,
}: DocumentSettingsPanelProps): JSX.Element {
  const words = DOCUMENT_SETTINGS_WORDS[kind];
  const headingId = useId();
  const title = useDocumentField(TITLE_FIELD);
  // A Single's title and slug are fixed by its configuration, and its slug
  // is not its address: only an entry of a collection edits them here.
  const fixed = useDocumentIdentity()?.kind !== "collection";
  return (
    <section
      aria-labelledby={headingId}
      className="nx-pb-setting__panel"
      data-document-settings={kind}
    >
      <h2 id={headingId} className="nx-pb-setting__heading">
        {words.heading}
      </h2>
      {title === null ? null : (
        <TitleRow
          field={title}
          fixed={fixed}
          control={control}
          // A page's title is held to the title rule; other documents'
          // titles to their own collections' rules.
          limited={kind === "page"}
        />
      )}
      {kind === "page" ? (
        <PageRows
          title={title}
          fixed={fixed}
          control={control}
          address={address}
          place={place}
          pageData={pageData}
        />
      ) : null}
      {own}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="nx-pb-doc-settings__all"
        onClick={onOpenSettings}
      >
        {words.all}
      </Button>
    </section>
  );
}

/**
 * A page's rows after its title: its address, its header & footer, its
 * search result and its data line. The homepage is reached at `/`: its
 * address and its search result say so, and its own address is the one
 * edited, kept for when another page is the homepage.
 */
function PageRows({
  title,
  fixed,
  control,
  address,
  place,
  pageData,
}: Pick<
  DocumentSettingsPanelProps,
  "control" | "address" | "place" | "pageData"
> & {
  title: DocumentField | null;
  fixed: boolean;
}): JSX.Element {
  const slug = useDocumentField(SLUG_FIELD);
  const home = useIsHomePage(address?.page);
  // Held as the title is: a past version on screen, someone else's claim, a
  // reader who may not edit. The picker writes the form directly, so it is
  // told, rather than trusted to ask.
  const held = title !== null && !title.writable;
  return (
    <>
      {home ? <HomeAddressRow address={address} /> : null}
      {!fixed && slug !== null && typeof slug.value === "string" ? (
        <AddressRow
          field={slug}
          address={address}
          label={home ? OWN_ADDRESS_LABEL : "Address"}
        />
      ) : null}
      <PageLayoutPicker control={control} disabled={held} />
      <SearchPlace
        place={place}
        at="panel"
        plain={
          <SearchSummary
            title={titleText(title?.value)}
            address={address}
            home={home}
          />
        }
      />
      {pageData}
    </>
  );
}

/**
 * A title as the entry shows it: text, or a number or a yes/no where a
 * collection redefines its title field so; nothing for no value.
 */
function titleText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

/**
 * The document's title: typed straight into the entry's own field. Shown,
 * not edited, where it is fixed (a Single's) or is not text, whose own
 * control is in Settings.
 *
 * A page's title (`limited`) also shows how many characters are left once
 * it nears 200, counted as people see them, and why it is refused, on the
 * field: blank or too long once changed (a title stored longer is kept
 * until it is edited, as the save keeps it), or the save's own refusal.
 * What is typed past the limit stays, never cut.
 */
function TitleRow({
  field,
  fixed,
  control,
  limited,
}: {
  field: DocumentField;
  fixed: boolean;
  /** The entry's form: the title it was loaded or saved with, and the save's refusal. */
  control: Control<FieldValues>;
  limited: boolean;
}): JSX.Element {
  const id = useId();
  const typed =
    field.value === undefined ||
    field.value === null ||
    typeof field.value === "string";
  const judged = limited && typed && !fixed;
  const value = titleText(field.value);
  // Counted as it reads, as the save counts it: without surrounding spaces.
  const limit = useTitleLimit(value, text => text.trim());
  const form = useFormState({ control, name: TITLE_FIELD });
  const problem = judged
    ? titleProblem(
        limit,
        // The title as last loaded or saved: a save that leaves it as it is
        // keeps it, so it is judged only once changed.
        titleText(form.defaultValues?.[TITLE_FIELD]),
        form.errors[TITLE_FIELD]?.message
      )
    : undefined;
  const left = judged ? limit.left : undefined;
  const describedBy = describedByOf(id, problem, left);
  return (
    <div className="nx-inspector__field">
      <Label htmlFor={id}>Title</Label>
      <Input
        id={id}
        value={value}
        disabled={!field.writable}
        readOnly={fixed || !typed}
        onChange={event => field.set(event.target.value)}
        onKeyDown={keepEnterFromThePage}
        {...(judged ? limit.composition : {})}
        aria-invalid={problem === undefined ? undefined : true}
        aria-describedby={
          describedBy.length === 0 ? undefined : describedBy.join(" ")
        }
      />
      <CharactersLeft id={`${id}-left`} left={left} />
      {problem === undefined ? null : (
        <p
          id={`${id}-problem`}
          role="alert"
          className="text-xs text-destructive"
        >
          {problem}
        </p>
      )}
    </div>
  );
}

/**
 * Why a page's title is refused on its field: the save's own refusal, else,
 * once it differs from `stored`, a blank title or one over the limit.
 */
function titleProblem(
  limit: TitleLimit,
  stored: string,
  refused: unknown
): string | undefined {
  if (typeof refused === "string" && refused !== "") return refused;
  if (limit.settled === stored) return undefined;
  return isInvisibleText(limit.settled)
    ? PAGE_TITLE_WORDS.needed
    : limit.tooLong;
}

/** A title field's description: its refusal and its count, where shown. */
function describedByOf(
  id: string,
  problem: string | undefined,
  left: number | undefined
): string[] {
  return [
    problem === undefined ? undefined : `${id}-problem`,
    left === undefined ? undefined : `${id}-left`,
  ].filter(part => part !== undefined);
}

/**
 * The page's address: its slug, typed into the entry's own field, and the
 * address it is saved at, which Copy copies. A slug changed since the save
 * does not move it until the page is saved, and the line says so.
 */
function AddressRow({
  field,
  address,
  label,
}: {
  field: DocumentField;
  address: SettingsAddress | null;
  /** What the slug is named: its address, or the homepage's own address. */
  label: string;
}): JSX.Element {
  const id = useId();
  const noteId = `${id}-note`;
  const saved = useSavedAddress(address, true).data?.path ?? null;
  return (
    <div className="nx-inspector__field">
      <Label htmlFor={id}>{label}</Label>
      <div className="nx-pb-doc-settings__address">
        <Input
          id={id}
          className="nx-pb-doc-settings__slug"
          value={typeof field.value === "string" ? field.value : ""}
          disabled={!field.writable}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          {...(address?.slugChanged === true
            ? { "aria-describedby": noteId }
            : {})}
          onChange={event => field.set(event.target.value)}
          onKeyDown={keepEnterFromThePage}
        />
        {saved === null ? null : <CopyAddress path={saved} />}
      </div>
      {address?.slugChanged === true ? (
        <p id={noteId} role="status" className="nx-inspector__note">
          The address changes when you save the page.
        </p>
      ) : null}
    </div>
  );
}

/**
 * The homepage's address as visitors reach it, `/`, read-only and badged,
 * with the line saying its own address (edited below) redirects there.
 */
function HomeAddressRow({
  address,
}: {
  address: SettingsAddress | null;
}): JSX.Element {
  const id = useId();
  const own = useSavedAddress(address, true).data?.path ?? null;
  return (
    <div className="nx-inspector__field" role="group" aria-labelledby={id}>
      <p id={id} className="nx-inspector__field-name">
        Address
      </p>
      <p className="nx-pb-doc-settings__home-address">
        <span className="nx-pb-setting__mono">/</span>
        <Badge variant="outline">{HOMEPAGE_BADGE}</Badge>
      </p>
      {own === null || own === "/" ? null : (
        <p className="nx-inspector__note">{homePageAddressLine(own)}</p>
      )}
    </div>
  );
}

/** Copies the page's saved address, and says it did for a moment. */
function CopyAddress({ path }: { path: string }): JSX.Element {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = (): void => {
    void navigator.clipboard?.writeText(path).then(
      () => {
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 2000);
      },
      () => setCopied(false)
    );
  };
  const Icon = copied ? Check : Copy;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className="nx-pb-doc-settings__copy"
      aria-label={copied ? "Address copied" : `Copy address ${path}`}
      title={copied ? "Copied" : "Copy address"}
      onClick={copy}
    >
      <Icon
        aria-hidden="true"
        className="nx-pb-setting__icon nx-pb-setting__icon--small"
      />
    </Button>
  );
}

/**
 * What a search result would show where nothing sets it: the page's title
 * over its address. Only where no plugin edits SEO, so no two summaries of
 * one page can disagree.
 */
function SearchSummary({
  title,
  address,
  home,
}: {
  title: string;
  address: SettingsAddress | null;
  /** Whether the page is the homepage, whose result names `/`. */
  home: boolean;
}): JSX.Element {
  const saved = useSavedAddress(address, true).data?.path ?? null;
  // The homepage's canonical address is the root, which search engines are
  // given; its own address redirects there.
  const shown = home ? "/" : saved;
  return (
    <section aria-label="Search result" className="nx-inspector__field">
      <p className="nx-inspector__field-name" aria-hidden="true">
        Search result
      </p>
      <div className="nx-pb-doc-settings__result">
        {shown === null ? null : (
          <p className="nx-pb-doc-settings__result-address">{shown}</p>
        )}
        <p className="nx-pb-doc-settings__result-title">
          {shareTitle(undefined, title)}
        </p>
      </div>
      <p className="nx-inspector__note">
        Built from the page&apos;s title and address.
      </p>
    </section>
  );
}

/**
 * Enter in a field submits the form it sits in, and the editor is drawn
 * inside the page's form: Enter here only ends the typing.
 */
function keepEnterFromThePage(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
  event.preventDefault();
}
