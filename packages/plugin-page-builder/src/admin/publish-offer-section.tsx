"use client";

/**
 * The publish question, asked in "Choose what to publish…": a publish of
 * chosen languages, or of the shared fields, puts their stored blocks live
 * past the editor's own Publish, so the question asked before that Publish
 * (`publish-offer`) is asked here instead, once, in the same dialog.
 *
 * Drawn under the parts as chosen, it names the components and header &
 * footer they use that aren't published, read by the server from what is
 * stored, as the author reads it. "Publish them too" is chosen at first, as
 * the leading answer: these parts go live without an editor's say, so their
 * own parts going live with them is what an author choosing them means. On
 * Confirm it asks again, and an answer that changed is put to the author
 * before anything goes live; one that cannot be had publishes as chosen.
 *
 * A stored read names each blocks field at top level, through named groups
 * (`hero.body`) or through a repeater's rows by each row's index
 * (`sections.2.body`), as the form holds them when the question is asked. A
 * field kept per language is read in each language chosen; one kept once for
 * every language, and the page's Layout, only when the shared fields go live.
 * What the read refuses (a field inside a group or repeater kept per language
 * whole) leaves the section saying it couldn't check, and the server still
 * says afterwards what went live without its parts.
 *
 * Where the chosen parts put blocks live, it also names the shared styles
 * those blocks draw with whose design changes aren't published, and the
 * changes they need (a new variable they name, the old default ★ of a block
 * type they take over), which go with them (`stylesChosen`), with
 * "Publish design changes too" ticked at first, as in the question asked
 * before the editor's own Publish (`publish-offer`): without them the blocks
 * go live unstyled. The blocks are the ones the readiness check reads for
 * the fields and languages chosen (its answer's `documents`), asked again
 * whenever the parts chosen change. A check that cannot be made says
 * nothing and publishes as chosen.
 *
 * On Confirm every check is made before anything is published: the parts
 * asked about again, and a style answer the author has not seen drawn
 * first. Then the design changes chosen go live, then the components, in
 * the order the editor's own Publish uses (`publishWithPage`).
 *
 * @module admin/publish-offer-section
 */
import {
  useBeforePublishParts,
  type useDocumentIdentity,
  type PublishPartsChosen,
  type PublishPartsDocument,
  type PublishPartsSectionProps,
} from "@nextlyhq/plugin-sdk/admin";
import { Checkbox, Spinner } from "@nextlyhq/ui";
import { TriangleAlert } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type RefObject,
} from "react";
import type { Control, FieldValues } from "react-hook-form";

import type {
  PublishReadinessResponse,
  PublishReadinessStoredRequest,
  UnpublishedDependency,
} from "../publish-readiness-contract";

import type { DesignChangeItem } from "./editor/design/design-changes";
import { useSavedPageLayoutAsk } from "./page-layout";
import { askPageStyles, type PageStyleChanges } from "./page-style-question";
import {
  consequenceFor,
  DependencyRows,
  keyOf,
  listedOrder,
  publishWithPage,
  requestReadiness,
  STYLE_PART_WORDS,
  StylePart,
  stylesChosen,
  withheldParts,
  type PublishSubject,
} from "./publish-offer-parts";

/** A blocks field a stored read can name, and how it is kept. */
export interface StorableField {
  readonly path: string;
  /** Whether it keeps a value per language rather than one for all. */
  readonly perLanguage: boolean;
}

/** What the section asks about, read from the editor when it asks. */
export interface OfferSectionSource {
  /** The blocks fields a stored read can name. */
  readonly fields: () => readonly StorableField[];
  /** The document's form, by which the design changes are found. */
  readonly form: object;
  /** The Layout the page names, or null. */
  readonly layout: string | null;
  /** Whether the page is drawn inside the site's default Layout instead. */
  readonly siteDefault?: boolean;
  readonly subject: PublishSubject;
}

/** The fields a stored read names: each once. */
function storableFields(fields: readonly StorableField[]): StorableField[] {
  const byPath = new Map<string, StorableField>();
  for (const field of fields) {
    if (!byPath.has(field.path)) {
      byPath.set(field.path, {
        path: field.path,
        perLanguage: field.perLanguage,
      });
    }
  }
  return [...byPath.values()];
}

/** The blocks fields a publish of `chosen` puts live, by how they are kept. */
function fieldsGoingLive(
  storable: readonly StorableField[],
  chosen: PublishPartsChosen
): { fields: string[]; sharedFields: string[] } {
  const pathsOf = (perLanguage: boolean): string[] =>
    storable
      .filter(field => field.perLanguage === perLanguage)
      .map(field => field.path);
  return {
    fields: chosen.locales.length === 0 ? [] : pathsOf(true),
    sharedFields: chosen.shared ? pathsOf(false) : [],
  };
}

/** The stored document a request names. */
function storedOf(
  document: PublishPartsDocument
): PublishReadinessStoredRequest["stored"] {
  return document.kind === "collection"
    ? { collection: document.slug, id: document.id }
    : { single: document.slug };
}

/**
 * The page's Layout, one of its shared fields, going live with them; a
 * default Layout is named only when it applies, so a request names what it
 * asks about.
 */
function layoutAsked(
  source: OfferSectionSource,
  shared: boolean
): Pick<PublishReadinessStoredRequest, "layout" | "siteDefault"> {
  if (!shared) return { layout: null };
  return source.siteDefault === true
    ? { layout: source.layout, siteDefault: true }
    : { layout: source.layout };
}

/** Whether a request asks about a Layout: one named, or the site's default. */
function asksLayout(
  asked: Pick<PublishReadinessStoredRequest, "layout" | "siteDefault">
): boolean {
  return typeof asked.layout === "string" || asked.siteDefault === true;
}

/**
 * The readiness request for a publish of `chosen`, or null when it puts
 * nothing live that a page depends on: the fields kept per language where a
 * language is chosen, and those kept once for every language, with the
 * Layout the page names, where the shared fields are. The Layout is asked
 * about alone where the shared fields carry no blocks field.
 */
function storedReadinessRequest(
  source: OfferSectionSource,
  document: PublishPartsDocument,
  chosen: PublishPartsChosen
): PublishReadinessStoredRequest | null {
  const { fields, sharedFields } = fieldsGoingLive(source.fields(), chosen);
  const layout = layoutAsked(source, chosen.shared);
  if (fields.length === 0 && sharedFields.length === 0 && !asksLayout(layout))
    return null;
  return {
    stored: storedOf(document),
    fields,
    ...(sharedFields.length === 0 ? {} : { sharedFields }),
    // Read only where a field kept per language is.
    locales: fields.length === 0 ? [] : chosen.locales,
    ...layout,
  };
}

/** What the parts a request reads use, in the words the section says it in. */
function usersOf(request: PublishReadinessStoredRequest): string {
  if (request.fields.length === 0) return "the shared fields use";
  return request.locales.length > 1
    ? "these languages use"
    : "this language uses";
}

/** The section's heading for what the chosen parts need. */
function sectionHeading(
  readiness: PublishReadinessResponse,
  request: PublishReadinessStoredRequest,
  subject: PublishSubject
): string {
  const users = usersOf(request);
  const { components, layout } = withheldParts(readiness);
  if (components === 0 && !layout) {
    return readiness.missing === 1
      ? `A component ${users} no longer exists`
      : `${String(readiness.missing)} components ${users} no longer exist`;
  }
  if (components === 0)
    return `This ${subject}'s header & footer isn't published`;
  const noun =
    components === 1 ? "1 component" : `${String(components)} components`;
  if (layout) {
    return `${noun} ${users} and this ${subject}'s header & footer aren't published`;
  }
  return `${noun} ${users} ${components === 1 ? "isn't" : "aren't"} published`;
}

/** What the section says while it asks, and once it has. */
type Answer =
  | { readonly status: "asking" }
  | { readonly status: "failed" }
  | {
      readonly status: "found";
      readonly readiness: PublishReadinessResponse;
      /** Whether it changed at Confirm from the answer drawn before. */
      readonly changed: boolean;
    };

/** An answer's parts, compared to tell whether it changed. */
function partsOf(readiness: PublishReadinessResponse): string {
  const entries = readiness.dependencies
    // Whether publishing a part also releases its other changes is part of
    // the answer the author confirms.
    .map(
      entry =>
        `${keyOf(entry)}:${String(entry.mayPublish)}:${String(entry.newSettings === true)}`
    )
    .sort();
  return `${entries.join("|")}#${String(readiness.missing)}`;
}

/** The answer to `request`, never thrown: one that cannot be had is said. */
async function answerTo(
  request: PublishReadinessStoredRequest
): Promise<Answer> {
  try {
    const readiness = await requestReadiness(request);
    return { status: "found", readiness, changed: false };
  } catch {
    return { status: "failed" };
  }
}

/** The answer drawn for a request, and the request it answers. */
interface Asked {
  readonly key: string;
  readonly answer: Promise<Answer>;
}

/** The author's choice of the parts to publish too. */
interface Chosen {
  readonly publishThem: boolean;
  readonly unchecked: ReadonlySet<string>;
}

/** The parts of `readiness` the author chose to publish too. */
function chosenParts(
  readiness: PublishReadinessResponse,
  chosen: Chosen
): UnpublishedDependency[] {
  if (!chosen.publishThem) return [];
  return readiness.dependencies.filter(
    entry => entry.mayPublish && !chosen.unchecked.has(keyOf(entry))
  );
}

/** Draws `answer` for `key`, kept by the request it answers. */
type DrawAnswer = (key: string, answer: Answer) => void;

/**
 * The answer for `key`, asked again whenever the parts chosen change, so an
 * answer about parts no longer chosen is never drawn. `asked` holds the
 * request last asked about, and the answer on its way, for the Confirm.
 */
function useOfferAnswer(key: string | null): {
  shown: Answer | null;
  asked: RefObject<Asked | null>;
  draw: DrawAnswer;
  /** The request the parts chosen now make, for a confirm still waiting. */
  current: RefObject<string | null>;
} {
  const [drawn, setDrawn] = useState<{ key: string; answer: Answer } | null>(
    null
  );
  const asked = useRef<Asked | null>(null);
  const current = useRef(key);
  useEffect(() => {
    current.current = key;
  });
  useEffect(() => {
    if (key === null) return undefined;
    let current = true;
    const answer = answerTo(JSON.parse(key) as PublishReadinessStoredRequest);
    asked.current = { key, answer };
    setDrawn({ key, answer: { status: "asking" } });
    void answer.then(found => {
      if (current) setDrawn({ key, answer: found });
    });
    return () => {
      current = false;
    };
  }, [key]);
  // An answer about parts no longer chosen, from a confirm that waited
  // past a change, replaces nothing.
  const draw = useCallback<DrawAnswer>((drawnKey, answer) => {
    if (drawnKey !== current.current) return;
    asked.current = { key: drawnKey, answer: Promise.resolve(answer) };
    setDrawn({ key: drawnKey, answer });
  }, []);
  return {
    shown: drawn?.key === key ? drawn.answer : null,
    asked,
    draw,
    current,
  };
}

/** What the Confirm reads, current when it is pressed. */
interface ConfirmContext {
  readonly source: RefObject<OfferSectionSource>;
  readonly document: PublishPartsDocument;
  readonly asked: RefObject<Asked | null>;
  readonly draw: DrawAnswer;
  readonly choice: RefObject<Chosen>;
  /** The request the parts chosen now make. */
  readonly current: RefObject<string | null>;
  /** The answer on screen, for whether the author saw it when they confirmed. */
  readonly shown: RefObject<Answer | null>;
}

/** Called off: the dialog closed, or the parts chosen changed meanwhile. */
function stopIfCalledOff(
  context: ConfirmContext,
  key: string,
  signal: AbortSignal
): void {
  if (signal.aborted || context.current.current !== key) {
    throw new DOMException("The publish was called off.", "AbortError");
  }
}

/**
 * What a confirmed publish puts live beside the chosen parts, once the
 * parts' checks have passed: nothing is published until every check has.
 */
interface Planned {
  /** The answer the publish acts on; null where none was had or asked. */
  readonly readiness: PublishReadinessResponse | null;
  /** The parts chosen to go too. */
  readonly parts: readonly UnpublishedDependency[];
  /** Throws where the publish was called off since the checks. */
  readonly stillOn: () => void;
}

/** Nothing to publish beside the chosen parts, and nothing to call off. */
const NOTHING_PLANNED: Planned = {
  readiness: null,
  parts: [],
  stillOn: () => undefined,
};

/**
 * Before the parts go live: parts the author never saw an answer about are
 * asked about first, and drawn, with nothing published while any is
 * missing. An answer that could not be had publishes as chosen, as the
 * section said it would.
 */
async function confirmFirstSeen(
  context: ConfirmContext,
  request: PublishReadinessStoredRequest,
  confirmed: { key: string; signal: AbortSignal }
): Promise<Planned> {
  const { key, signal } = confirmed;
  const found = await answerTo(request);
  context.draw(key, found);
  // Parts not live, or missing: either is put to the author first.
  if (found.status === "found" && !allLive(found.readiness)) {
    throw new DOMException("Check what goes live with it.", "AbortError");
  }
  return {
    readiness: found.status === "found" ? found.readiness : null,
    parts: [],
    stillOn: () => stopIfCalledOff(context, key, signal),
  };
}

/**
 * Asked again on Confirm, since what is stored may have changed since it was
 * drawn: a change, or an answer that cannot be had, is put to the author
 * before anything goes live; otherwise the parts chosen are planned.
 */
async function confirmDrawn(
  context: ConfirmContext,
  confirmed: { key: string; choice: Chosen; signal: AbortSignal },
  request: PublishReadinessStoredRequest,
  before: PublishReadinessResponse
): Promise<Planned> {
  const { key, choice, signal } = confirmed;
  const again = await answerTo(request);
  stopIfCalledOff(context, key, signal);
  // Not checked again: nothing is published on an answer that may be stale.
  // The section says it couldn't check, and a second confirm publishes the
  // parts as chosen, as one never checked does.
  if (again.status !== "found") {
    context.draw(key, again);
    throw new DOMException("What goes live with it is unknown.", "AbortError");
  }
  const now = again.readiness;
  if (partsOf(now) !== partsOf(before)) {
    context.draw(key, { status: "found", readiness: now, changed: true });
    throw new DOMException("What goes live with it changed.", "AbortError");
  }
  // The choice the author confirmed, not one made since for other parts.
  return {
    readiness: now,
    parts: chosenParts(now, choice),
    stillOn: () => stopIfCalledOff(context, key, signal),
  };
}

/** The parts' checks run on Confirm, with the parts as sent. */
async function confirmOffer(
  context: ConfirmContext,
  sent: PublishPartsChosen,
  signal: AbortSignal
): Promise<Planned> {
  const choice = context.choice.current;
  // An answer still on its way when the author confirmed was never seen:
  // what it finds is shown, and asks for another confirm.
  const seen = context.shown.current;
  const sawAnswer = seen !== null && seen.status !== "asking";
  const request = storedReadinessRequest(
    context.source.current,
    context.document,
    sent
  );
  if (request === null) return NOTHING_PLANNED;
  const key = JSON.stringify(request);
  // Waited for while it is on its way: the Confirm is held meanwhile.
  const asked = context.asked.current;
  const before = asked?.key === key ? await asked.answer : null;
  if (before === null || !sawAnswer) {
    return confirmFirstSeen(context, request, { key, signal });
  }
  if (before.status !== "found") return NOTHING_PLANNED;
  return confirmDrawn(
    context,
    { key, choice, signal },
    request,
    before.readiness
  );
}

/** Whether everything the parts use is live, so there is nothing to say. */
function allLive(readiness: PublishReadinessResponse): boolean {
  return readiness.dependencies.length === 0 && readiness.missing === 0;
}

/** Said while the answer is on its way. */
function AskingLine({ users }: { users: string }): JSX.Element {
  return (
    <p
      role="status"
      className="flex items-center gap-2 text-sm text-muted-foreground"
    >
      <Spinner size="sm" />
      {`Checking whether the components ${users} are published…`}
    </p>
  );
}

/** Said when no answer could be had: the publish goes on as chosen. */
function FailedLine({ users }: { users: string }): JSX.Element {
  return (
    <p className="flex items-start gap-2 text-sm text-muted-foreground">
      <TriangleAlert
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-warning"
      />
      {`Couldn't check whether the components ${users} are published. You can still publish; any that aren't stay as they are.`}
    </p>
  );
}

/** What the chosen parts use that isn't published, with the offer. */
function FoundSection({
  found,
  changed,
  request,
  subject,
  choice,
  onChoice,
  busy,
}: {
  found: PublishReadinessResponse;
  changed: boolean;
  request: PublishReadinessStoredRequest;
  subject: PublishSubject;
  choice: Chosen;
  onChoice: (change: (previous: Chosen) => Chosen) => void;
  /** A confirm is under way: the choice it was made with holds until done. */
  busy: boolean;
}): JSX.Element {
  const headingId = useId();
  const publishId = useId();
  const offered = found.dependencies.filter(entry => entry.mayPublish);
  return (
    <section
      aria-labelledby={headingId}
      className="space-y-2 rounded-md border border-border p-3"
    >
      <p
        id={headingId}
        className="flex items-start gap-2 text-sm font-medium text-foreground"
      >
        <TriangleAlert
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-warning"
        />
        <span>{sectionHeading(found, request, subject)}</span>
      </p>
      {changed ? (
        <p role="status" className="text-sm text-foreground">
          This changed since it was shown. Check it, then confirm again.
        </p>
      ) : null}
      <p className="text-sm text-muted-foreground">
        {consequenceFor(found, subject)}
      </p>
      <DependencyRows
        entries={listedOrder(found.dependencies)}
        unchecked={choice.unchecked}
        onUncheckedChange={change => {
          onChoice(previous => ({
            ...previous,
            unchecked: change(previous.unchecked),
          }));
        }}
        disabled={busy || !choice.publishThem}
      />
      {offered.length === 0 ? null : (
        <div className="flex items-center gap-2">
          <Checkbox
            disabled={busy}
            id={publishId}
            checked={choice.publishThem}
            onCheckedChange={checked => {
              onChoice(previous => ({
                ...previous,
                publishThem: checked === true,
              }));
            }}
          />
          <label htmlFor={publishId} className="text-sm">
            Publish them too
          </label>
        </div>
      )}
    </section>
  );
}

/**
 * The design changes on the styles an answer's documents draw with, and the
 * documents they were read for (`documentsRead`).
 */
type StyleAnswer =
  | { readonly status: "asking"; readonly read: string }
  | {
      readonly status: "done";
      readonly read: string;
      readonly styles: PageStyleChanges | null;
    };

/** The documents a readiness answer read, as one key: what a style answer is for. */
function documentsRead(readiness: PublishReadinessResponse): string {
  return JSON.stringify(readiness.documents ?? []);
}

/**
 * The design changes on the styles the documents `read` names draw with:
 * none, with nothing asked, where the chosen parts put no blocks live.
 */
function stylesOf(
  form: object,
  read: string
): Promise<PageStyleChanges | null> {
  const documents = JSON.parse(read) as unknown[];
  return documents.length === 0
    ? Promise.resolve(null)
    : askPageStyles(form, () => documents);
}

/**
 * The style answer for the documents the readiness answer drawn read, asked
 * again whenever they change, and the answer on its way, for a Confirm
 * pressed before it is drawn.
 */
function useStyleAnswer(
  form: object,
  readiness: PublishReadinessResponse | null
): {
  shown: StyleAnswer | null;
  pending: RefObject<{
    readonly read: string;
    readonly answer: Promise<PageStyleChanges | null>;
  } | null>;
  draw: (read: string, styles: PageStyleChanges | null) => void;
} {
  const read = readiness === null ? null : documentsRead(readiness);
  const [shown, setShown] = useState<StyleAnswer | null>(null);
  const pending = useRef<{
    readonly read: string;
    readonly answer: Promise<PageStyleChanges | null>;
  } | null>(null);
  useEffect(() => {
    if (read === null) return undefined;
    let current = true;
    const answer = stylesOf(form, read);
    pending.current = { read, answer };
    setShown({ status: "asking", read });
    void answer.then(styles => {
      if (current) setShown({ status: "done", read, styles });
    });
    return () => {
      current = false;
    };
  }, [form, read]);
  const draw = useCallback(
    (drawnRead: string, styles: PageStyleChanges | null) => {
      pending.current = { read: drawnRead, answer: Promise.resolve(styles) };
      setShown({ status: "done", read: drawnRead, styles });
    },
    []
  );
  return { shown: shown?.read === read ? shown : null, pending, draw };
}

/** The design changes Confirm publishes, with what they were read as. */
interface ChosenStyles {
  readonly changes: PageStyleChanges | null;
  readonly items: readonly DesignChangeItem[];
}

const NO_STYLES: ChosenStyles = { changes: null, items: [] };

/**
 * On Confirm, before anything is published: the design changes chosen for
 * the documents `readiness` read. An answer the author never saw for them is
 * drawn first, with nothing published, when it names any.
 */
async function confirmStyles(
  style: {
    readonly form: object;
    readonly shown: StyleAnswer | null;
    readonly pending: {
      readonly read: string;
      readonly answer: Promise<PageStyleChanges | null>;
    } | null;
    readonly draw: (read: string, styles: PageStyleChanges | null) => void;
    readonly publishToo: boolean;
  },
  readiness: PublishReadinessResponse | null
): Promise<ChosenStyles> {
  if (readiness === null) return NO_STYLES;
  const read = documentsRead(readiness);
  const { shown } = style;
  if (shown?.status === "done" && shown.read === read) {
    return {
      changes: shown.styles,
      items: stylesChosen(shown.styles, style.publishToo),
    };
  }
  const styles = await (style.pending?.read === read
    ? style.pending.answer
    : stylesOf(style.form, read));
  style.draw(read, styles);
  if (styles !== null) {
    throw new DOMException("Check what goes live with it.", "AbortError");
  }
  return NO_STYLES;
}

/**
 * The shared styles' part of the section: the answer drawn, whether its
 * design changes go too (ticked at first, and again for each new answer),
 * and the check Confirm makes for them.
 */
function useStyleChoice(
  form: object,
  readiness: PublishReadinessResponse | null
): {
  styles: PageStyleChanges | null;
  publishToo: boolean;
  setPublishToo: (publishToo: boolean) => void;
  confirm: (
    readiness: PublishReadinessResponse | null
  ) => Promise<ChosenStyles>;
} {
  const style = useStyleAnswer(form, readiness);
  // Ticked at first: the design changes go with the blocks that wear them.
  const [publishToo, setPublishToo] = useState(true);
  const now = useRef({ shown: style.shown, publishToo });
  useEffect(() => {
    now.current = { shown: style.shown, publishToo };
  });
  const styles = style.shown?.status === "done" ? style.shown.styles : null;
  useEffect(() => {
    setPublishToo(true);
  }, [styles]);
  const { pending, draw } = style;
  const confirm = useCallback(
    (asked: PublishReadinessResponse | null) =>
      confirmStyles(
        { ...now.current, form, pending: pending.current, draw },
        asked
      ),
    [form, pending, draw]
  );
  return { styles, publishToo, setPublishToo, confirm };
}

/** The section's part for the shared styles, drawn once its answer names any. */
function StylesSection({
  styles,
  subject,
  publishToo,
  onPublishTooChange,
  busy,
}: {
  styles: PageStyleChanges;
  subject: PublishSubject;
  publishToo: boolean;
  onPublishTooChange: (publishToo: boolean) => void;
  busy: boolean;
}): JSX.Element {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="space-y-2 rounded-md border border-border p-3"
    >
      <p
        id={headingId}
        className="flex items-start gap-2 text-sm font-medium text-foreground"
      >
        <TriangleAlert
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-warning"
        />
        <span>{STYLE_PART_WORDS.heading(styles.items.length, subject)}</span>
      </p>
      <p className="text-sm text-muted-foreground">
        {STYLE_PART_WORDS.consequence(subject)}
      </p>
      <StylePart
        styles={styles}
        subject={subject}
        publishToo={publishToo}
        onPublishTooChange={onPublishTooChange}
        disabled={busy}
      />
    </section>
  );
}

/** The section, drawn with the parts as chosen. */
function OfferSectionBody({
  source,
  document,
  locales,
  shared,
}: PublishPartsSectionProps & {
  source: RefObject<OfferSectionSource>;
}): JSX.Element | null {
  const request = storedReadinessRequest(source.current, document, {
    locales,
    shared,
  });
  const { shown, asked, draw, current } = useOfferAnswer(
    request === null ? null : JSON.stringify(request)
  );
  const readiness = shown?.status === "found" ? shown.readiness : null;
  const styleChoice = useStyleChoice(source.current.form, readiness);
  const [choice, setChoice] = useState<Chosen>({
    publishThem: true,
    unchecked: new Set(),
  });
  const latestChoice = useRef(choice);
  const shownNow = useRef(shown);
  useEffect(() => {
    latestChoice.current = choice;
    shownNow.current = shown;
  });
  // While a confirm runs: the choice of what to publish too holds.
  const [confirming, setConfirming] = useState(false);
  // A new answer starts with everything the author may publish chosen.
  useEffect(() => {
    setChoice({ publishThem: true, unchecked: new Set() });
  }, [readiness]);
  useBeforePublishParts(async (sent, signal) => {
    setConfirming(true);
    try {
      // Every check first, the parts' and the styles', so nothing is
      // published while the author is still to be asked.
      const planned = await confirmOffer(
        {
          source,
          document,
          asked,
          draw,
          choice: latestChoice,
          current,
          shown: shownNow,
        },
        sent,
        signal
      );
      const styles = await styleChoice.confirm(planned.readiness);
      planned.stillOn();
      await publishWithPage(
        {
          design:
            styles.changes === null
              ? null
              : { items: styles.items, publish: styles.changes.publish },
          parts: planned.parts,
          readiness: planned.readiness,
        },
        source.current.subject,
        signal
      );
    } finally {
      setConfirming(false);
    }
  });

  if (request === null || shown === null) return null;
  const stylesPart =
    styleChoice.styles === null ? null : (
      <StylesSection
        styles={styleChoice.styles}
        subject={source.current.subject}
        publishToo={styleChoice.publishToo}
        onPublishTooChange={styleChoice.setPublishToo}
        busy={confirming}
      />
    );
  return (
    <>
      <PartsAnswer
        shown={shown}
        request={request}
        subject={source.current.subject}
        choice={choice}
        onChoice={setChoice}
        busy={confirming}
      />
      {stylesPart}
    </>
  );
}

/** What the section says of the parts the chosen blocks place. */
function PartsAnswer({
  shown,
  request,
  subject,
  choice,
  onChoice,
  busy,
}: {
  shown: Answer;
  request: PublishReadinessStoredRequest;
  subject: PublishSubject;
  choice: Chosen;
  onChoice: (change: (previous: Chosen) => Chosen) => void;
  busy: boolean;
}): JSX.Element | null {
  if (shown.status === "asking") return <AskingLine users={usersOf(request)} />;
  if (shown.status === "failed") return <FailedLine users={usersOf(request)} />;
  if (allLive(shown.readiness)) return null;
  return (
    <FoundSection
      found={shown.readiness}
      changed={shown.changed}
      request={request}
      subject={subject}
      choice={choice}
      onChoice={onChoice}
      busy={busy}
    />
  );
}

/** What the editor's companion hands the section, read when it asks. */
export interface OfferSectionInput {
  /** The blocks fields as stored, by form path, rows as saved among them. */
  readonly fields: () => readonly StorableField[];
  /** The document's form, whose saved values name the page's Layout. */
  readonly control: Control<FieldValues>;
  /**
   * The document, as the editor names it: the section is drawn in a dialog
   * beside the editor, where it is not in context.
   */
  readonly identity: ReturnType<typeof useDocumentIdentity>;
  readonly subject: PublishSubject;
}

/** What the section asks about, from the companion's input and the Layout. */
function sourceOf(
  input: OfferSectionInput,
  layout: { layout: string | null; siteDefault: boolean }
): OfferSectionSource {
  return {
    fields: () => storableFields(input.fields()),
    form: input.control,
    layout: layout.layout,
    ...(layout.siteDefault ? { siteDefault: true } : {}),
    subject: input.subject,
  };
}

/**
 * The publish question's section of "Choose what to publish…", fetched when
 * first drawn. It asks about the Layout as stored (the form's saved values),
 * since the dialog puts stored parts live and a menu opens it without saving
 * a choice made since. `onMounted` is told once its step is registered, so a
 * confirm pressed while its code was on its way waits for it.
 */
export function OfferSection({
  input,
  onMounted,
  ...props
}: PublishPartsSectionProps & {
  input: RefObject<OfferSectionInput>;
  onMounted?: () => void;
}): JSX.Element | null {
  const layout = useSavedPageLayoutAsk(
    input.current.control,
    input.current.identity
  );
  const current = sourceOf(input.current, layout);
  const source = useRef(current);
  source.current = current;
  // After the body's own effects, a child's running first: its step is
  // registered by the time this says it is here.
  useEffect(() => {
    onMounted?.();
  }, [onMounted]);
  return <OfferSectionBody {...props} source={source} />;
}
