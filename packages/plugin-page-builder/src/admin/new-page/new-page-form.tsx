"use client";

/**
 * The New page dialog's body: Title, the page URL made from it as a hint,
 * then Cancel and "Create page". A page is made from its title alone: the
 * URL follows the title and is changed later in Page settings, the header
 * and footer are the site's, as for any page that chooses none, and the
 * page starts empty, ready in the page editor.
 *
 * Nothing is created until "Create page" is pressed (or Enter in Title):
 * leaving the field does nothing, and Escape or Cancel closes without
 * creating. The button can always be pressed, so a missing title is said
 * where it is missing, on the Title field, which takes focus; nothing under
 * the button. A refusal keeps the dialog open with the title typed: a
 * refusal of the title on Title, a field the page also needs named with the
 * server's words, anything else above the buttons.
 *
 * @module admin/new-page/new-page-form
 */
import { isInvisibleText } from "@nextlyhq/blocks-engine";
import {
  apiErrorMessage,
  navigateTo,
  validationIssues,
} from "@nextlyhq/plugin-sdk/admin";
import { Button, Input, Label } from "@nextlyhq/ui";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type RefObject,
} from "react";

import {
  pageSlugOfTitle,
  pageTitleFallsBack,
  type CreatedPageItem,
  type CreatePageRequest,
  type NewPageFacts,
} from "../../pages-write-contract";
import { entryCreatePath } from "../editor/mount/builder-address";
import {
  charactersLeftWords,
  useTitleLimit,
  type CompositionHandlers,
} from "../editor/shared/title-limit";
import { createPage } from "../pages-client";

import { useNewPageFacts } from "./new-page-facts";
import { NewPageUrlHint } from "./new-page-url";
import { fieldWords, NEW_PAGE_WORDS } from "./new-page-words";

/** What the author answered when the page on screen holds unsaved work. */
export type UnsavedAnswer = "saved" | "discard" | "keep";

/**
 * The page on screen's unsaved work, asked about before anything is made:
 * `ask` resolves once a chosen Save has succeeded ("saved"), with
 * "discard", or with "keep" for Keep editing or a Save that failed.
 */
export interface UnsavedWorkAsk {
  readonly ask: () => Promise<UnsavedAnswer>;
  /** Lets the move to the new page go without the leave guard asking again. */
  readonly leaveWithoutWarning: () => void;
}

export interface NewPageFormProps {
  /** The collection the page is made in. */
  readonly collection: string;
  /** The page on screen's unsaved work, where there is any to ask about. */
  readonly unsaved?: UnsavedWorkAsk;
  readonly onCancel: () => void;
  /** Called with the page once made; the caller opens it. */
  readonly onCreated: (page: CreatedPageItem) => void;
  /** Told the collection's facts as they arrive, for the dialog's title. */
  readonly onFacts?: (facts: NewPageFacts) => void;
  /**
   * Told, once, that the collection holds no pages, so the dialog can't make
   * its entries: the caller hands the author to its create form instead.
   */
  readonly onHoldsNoPages?: () => void;
}

/**
 * The fields a create names that are the dialog's own rather than the
 * page's other fields: the title it asks for, and the URL and collection it
 * makes the page with.
 */
const OWN_FIELDS = new Set(["title", "slug", "collection"]);

/** A refused create, sorted by where the dialog shows each part. */
interface Refusal {
  readonly title?: string;
  /** Fields the dialog doesn't ask for, each with the server's words. */
  readonly fields: readonly { path: string; message: string }[];
  /** Anything else: the server's reason, above the buttons. */
  readonly general?: string;
}

/** Sort a create's refusal into the places the dialog shows it. */
function refusalOf(error: unknown): Refusal {
  const issues = validationIssues(error).map(issue => ({
    path: issue.path ?? "",
    message: issue.message ?? "",
  }));
  if (issues.length === 0) {
    return {
      fields: [],
      general: apiErrorMessage(error, "Couldn't create the page."),
    };
  }
  const own = (issue: { path: string }) =>
    OWN_FIELDS.has(issue.path.split(".")[0] ?? "");
  const fields = issues.filter(issue => !own(issue));
  // The title is said on Title; the URL and the collection have no field
  // here, so what is said of them goes above the buttons.
  const title = issues.find(issue => issue.path === "title")?.message;
  const elsewhere = issues.filter(
    issue => own(issue) && issue.path !== "title"
  );
  return {
    ...(title === undefined ? {} : { title }),
    fields,
    ...(elsewhere.length === 0
      ? {}
      : { general: elsewhere.map(issue => issue.message).join(" ") }),
  };
}

/**
 * Below 600 px wide the dialog is a full-height sheet, whichever frame holds
 * it: the admin's, from a list, or the builder's own. Carried by the form,
 * since the list's frame is the admin's to draw; matched only where this
 * form is inside, so no other dialog changes.
 */
const SHEET_BELOW_600 = `@media (max-width: 599.98px) {
  [data-slot="dialog-content"]:has([data-slot="new-page-form"]) {
    inset: 0;
    translate: none;
    width: 100%;
    max-width: none;
    height: 100dvh;
    border-width: 0;
    border-radius: 0;
    display: flex;
    flex-direction: column;
    overflow-y: auto;
  }
  [data-slot="new-page-form"] {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
  }
  [data-slot="new-page-footer"] {
    margin-top: auto;
  }
  [data-slot="new-page-footer"] > p {
    flex-basis: 100%;
  }
  [data-slot="new-page-footer"] > button {
    flex: 1 1 0;
  }
}`;

/**
 * The create: asked about unsaved work first where there is any, so Keep
 * editing makes nothing; then made; and on Discard, only once made, the
 * move to it let go without the leave guard asking again.
 *
 * A dismissed dialog opens nothing: once Cancel is pressed or the form is
 * gone (Escape, a click outside, the dialog opened again), a create still
 * on its way neither opens its page nor lets a move go unasked.
 */
function useCreate(
  unsaved: UnsavedWorkAsk | undefined,
  onCreated: (page: CreatedPageItem) => void
): {
  busy: boolean;
  refusal: Refusal | undefined;
  setRefusal: (refusal: Refusal | undefined) => void;
  create: (request: CreatePageRequest) => Promise<void>;
  dismiss: () => void;
} {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | undefined>(undefined);
  // Moved on by each create and by each dismissal: a create whose number
  // has moved on was dismissed.
  const attempt = useRef(0);
  const dismiss = () => {
    attempt.current += 1;
  };
  useEffect(() => dismiss, []);
  const create = async (request: CreatePageRequest): Promise<void> => {
    if (busy) return;
    attempt.current += 1;
    const mine = attempt.current;
    const dismissed = () => attempt.current !== mine;
    setRefusal(undefined);
    setBusy(true);
    try {
      const answer = unsaved === undefined ? "saved" : await unsaved.ask();
      if (answer === "keep" || dismissed()) return;
      let page: CreatedPageItem;
      try {
        page = await createPage(request);
      } catch (error) {
        if (!dismissed()) setRefusal(refusalOf(error));
        return;
      }
      if (dismissed()) return;
      if (answer === "discard") unsaved?.leaveWithoutWarning();
      onCreated(page);
    } finally {
      setBusy(false);
    }
  };
  return { busy, refusal, setRefusal, create, dismiss };
}

/** The title, and what the read says about the page it would make. */
function useInputs(
  collection: string,
  onFacts: ((facts: NewPageFacts) => void) | undefined
) {
  const [title, setTitle] = useState("");
  const read = useNewPageFacts({ collection, title });
  const facts = read.facts;
  useEffect(() => {
    if (facts !== undefined) onFacts?.(facts);
  }, [facts, onFacts]);
  return { title, setTitle, read, facts };
}

export function NewPageForm({
  collection,
  unsaved,
  onCancel,
  onCreated,
  onFacts,
  onHoldsNoPages,
}: NewPageFormProps): JSX.Element {
  const id = useId();
  const titleField = useRef<HTMLInputElement>(null);
  const inputs = useInputs(collection, onFacts);
  const { facts } = inputs;
  const holdsNoPages = inputs.read.holdsNoPages;
  useEffect(() => {
    if (holdsNoPages) onHoldsNoPages?.();
  }, [holdsNoPages, onHoldsNoPages]);
  const { busy, refusal, setRefusal, create, dismiss } = useCreate(
    unsaved,
    onCreated
  );
  const { limit, titled, setMissing, onTitle, problem } = useTitleRule(
    inputs,
    refusal,
    setRefusal
  );
  // A collection whose pages have no URL of their own has no hint.
  const hinted = facts === undefined || facts.address !== null;

  return (
    <form
      className="grid min-w-0 gap-4"
      data-slot="new-page-form"
      noValidate
      onSubmit={event => {
        event.preventDefault();
        // Nothing is made while the title is refused: the field says why
        // (missing is said once asked), keeps the text, and takes focus.
        if (titled && limit.tooLong === undefined) {
          void create({ collection, title: inputs.title.trim() });
          return;
        }
        setMissing(!titled);
        titleField.current?.focus();
      }}
    >
      <TitleRow
        id={`${id}-title`}
        input={titleField}
        title={inputs.title}
        onTitle={onTitle}
        problem={problem}
        left={limit.left}
        composition={limit.composition}
        hintId={hinted ? `${id}-url` : undefined}
      >
        {hinted ? (
          <NewPageUrlHint
            id={`${id}-url`}
            address={facts?.address ?? undefined}
            current={inputs.read.current}
            fromTitle={titled ? pageSlugOfTitle(inputs.title) : ""}
            fallsBack={titled && pageTitleFallsBack(inputs.title.trim())}
          />
        ) : null}
      </TitleRow>
      <Refused collection={collection} refusal={refusal} />
      <style>{SHEET_BELOW_600}</style>
      <Footer
        facts={facts}
        busy={busy}
        onCancel={() => {
          dismiss();
          onCancel();
        }}
      />
    </form>
  );
}

/**
 * The title held to the title rule: its limit, whether it holds anything
 * visible, and why it is refused on its field (missing once Create page was
 * pressed, else over the limit as it is typed, else the server's refusal),
 * each refusal going once the title is typed again.
 */
function useTitleRule(
  inputs: { title: string; setTitle: (title: string) => void },
  refusal: Refusal | undefined,
  setRefusal: (refusal: Refusal | undefined) => void
) {
  // Set once "Create page" was pressed with no title, and cleared as soon as
  // one is typed: checked when the author asks to create, then as they fix it.
  const [missing, setMissing] = useState(false);
  // Counted as the page is made: trimmed. A title of spaces or zero-width
  // characters reads as blank, so it is missing too.
  const limit = useTitleLimit(inputs.title, text => text.trim());
  const onTitle = (next: string) => {
    inputs.setTitle(next);
    if (!isInvisibleText(next)) setMissing(false);
    if (refusal?.title !== undefined) {
      setRefusal({ ...refusal, title: undefined });
    }
  };
  return {
    limit,
    titled: !isInvisibleText(inputs.title),
    setMissing,
    onTitle,
    problem: missing
      ? NEW_PAGE_WORDS.titleNeeded
      : (limit.tooLong ?? refusal?.title),
  };
}

/** A refusal shown above the buttons: fields the page also needs, or the server's reason. */
function Refused({
  collection,
  refusal,
}: {
  collection: string;
  refusal: Refusal | undefined;
}): JSX.Element {
  return (
    <>
      <AlsoNeeded collection={collection} fields={refusal?.fields ?? []} />
      {refusal?.general === undefined ? null : (
        <p role="alert" className="text-sm text-destructive">
          {refusal.general}
        </p>
      )}
    </>
  );
}

/**
 * "Title", focused when the dialog opens, with the page URL hint under it
 * and, where the title is missing or refused, why, both read with the field.
 */
function TitleRow({
  id,
  input,
  title,
  onTitle,
  problem,
  left,
  composition,
  hintId,
  children,
}: {
  id: string;
  input: RefObject<HTMLInputElement | null>;
  title: string;
  onTitle: (title: string) => void;
  problem: string | undefined;
  /** The characters left under the limit, once the title nears it. */
  left: number | undefined;
  composition: CompositionHandlers;
  hintId: string | undefined;
  children: JSX.Element | null;
}): JSX.Element {
  const problemId = `${id}-problem`;
  const leftId = `${id}-left`;
  // The count, the note that the address falls back, the hint, and the line
  // under it saying the URL moved on, each empty until it applies: an empty
  // description adds nothing to what is read.
  const describedBy = [
    problem === undefined ? undefined : problemId,
    left === undefined ? undefined : leftId,
    hintId === undefined ? undefined : `${hintId}-fallback`,
    hintId,
    hintId === undefined ? undefined : `${hintId}-moved`,
  ].filter(part => part !== undefined);
  return (
    <div className="grid gap-1.5" data-slot="new-page-title">
      <Label htmlFor={id}>{NEW_PAGE_WORDS.title}</Label>
      <Input
        ref={input}
        id={id}
        value={title}
        autoFocus
        autoComplete="off"
        aria-invalid={problem === undefined ? undefined : true}
        aria-describedby={
          describedBy.length === 0 ? undefined : describedBy.join(" ")
        }
        onChange={event => onTitle(event.target.value)}
        {...composition}
        className="h-9"
      />
      {/* The admin's own look for the count, this dialog being the admin's. */}
      {left === undefined ? null : (
        <p
          id={leftId}
          className={
            left < 0
              ? "text-xs tabular-nums text-destructive"
              : "text-xs tabular-nums text-muted-foreground"
          }
          data-slot="title-characters-left"
        >
          {charactersLeftWords(left)}
        </p>
      )}
      {problem === undefined ? null : (
        <p id={problemId} role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
      {children}
    </div>
  );
}

/**
 * Cancel and the button that makes the page, after a note where the page
 * is published at once: a collection with drafts makes a draft, which the
 * page editor shows, so only the other case is said.
 */
function Footer({
  facts,
  busy,
  onCancel,
}: {
  facts: NewPageFacts | undefined;
  busy: boolean;
  onCancel: () => void;
}): JSX.Element {
  return (
    <div
      className="-mx-6 -mb-6 mt-1 flex flex-wrap items-center justify-end gap-2 border-t border-border px-6 py-3"
      data-slot="new-page-footer"
    >
      <p className="mr-auto text-xs text-muted-foreground empty:hidden">
        {facts === undefined || facts.drafts
          ? null
          : NEW_PAGE_WORDS.visibleAtOnce}
      </p>
      <Button type="button" variant="outline" onClick={onCancel}>
        {NEW_PAGE_WORDS.cancel}
      </Button>
      <Button type="submit" disabled={busy}>
        {busy ? NEW_PAGE_WORDS.creating : NEW_PAGE_WORDS.createPage}
      </Button>
    </div>
  );
}

/**
 * The fields a create was refused for that the dialog doesn't draw, each
 * named with the server's words, and the way to fill them on the form.
 */
function AlsoNeeded({
  collection,
  fields,
}: {
  collection: string;
  fields: readonly { path: string; message: string }[];
}): JSX.Element | null {
  if (fields.length === 0) return null;
  return (
    // The border at full strength: faded, it fell below the 3:1 a boundary needs on the page.
    <div
      role="alert"
      className="grid gap-2 rounded-md border border-destructive bg-destructive/5 p-3"
      data-slot="new-page-also-needed"
    >
      <p className="text-sm font-medium">{NEW_PAGE_WORDS.alsoNeeded}</p>
      <ul className="grid gap-1.5">
        {fields.map(field => (
          <li key={field.path} className="grid gap-0.5">
            <span className="text-sm">{fieldWords(field.path)}</span>
            <span className="text-xs text-destructive">{field.message}</span>
          </li>
        ))}
      </ul>
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => navigateTo(entryCreatePath(collection))}
        >
          {NEW_PAGE_WORDS.openForm}
        </Button>
      </div>
    </div>
  );
}
