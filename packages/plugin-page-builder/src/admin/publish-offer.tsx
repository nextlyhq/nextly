"use client";

/**
 * The question asked before a publish that would leave a page's components,
 * its Layout or the design changes of the shared styles it draws with
 * unpublished: publish the page only, or publish them too.
 *
 * It never blocks. For components and the Layout, "Publish page only" is the
 * leading choice, because publishing a page before its parts is an ordinary
 * order of work: visitors see the page as it was meant, its parts as they
 * were last published. For shared styles, "Publish design changes too" is
 * ticked to begin with and the leading choice reads "Publish page with
 * design changes", because a page published without them is not just older:
 * its blocks go live without their styles, and a style made since is not
 * there at all. Unticking it says so, naming the styles, before the page goes
 * live alone. Every part is offered only to an author who may publish it,
 * and each is published as them: one they cannot publish is named with the
 * reason and left as it is. Cancel, Esc and a click outside call the publish
 * off, which leaves the save state unchanged.
 *
 * Asked from the action runner's before-action hook, right before the page
 * goes live (`beforeGoingLive`), so every way of publishing asks it, from the
 * top bar, the menu or a plugin's `run`, and a Publish that opens the choice
 * of what goes live instead asks there, once (`PublishOfferSection`). A check
 * that cannot be made publishes as before: the server still says afterwards
 * what went live without its parts. An edit made while the server answers is
 * asked about too, before the publish goes ahead.
 *
 * The design changes are read by the companion that offers the site's
 * waiting changes (`DesignChangesOffer`), which lends this question how to
 * read and publish those on the styles the page draws with
 * (`page-style-question`); where it has lent nothing, nothing is asked about
 * them.
 *
 * @module admin/publish-offer
 */
import type { ComponentLookup } from "@nextlyhq/blocks-engine";
import {
  useBeforeDocumentAction,
  useDocumentDetails,
  useDocumentFieldsOfType,
  useDocumentIdentity,
} from "@nextlyhq/plugin-sdk/admin";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from "@nextlyhq/ui";
import { TriangleAlert } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type JSX,
} from "react";

import { BLOCKS_TYPE } from "../fields/blocks-type";
import type {
  PublishReadinessRequest,
  PublishReadinessResponse,
  UnpublishedDependency,
} from "../publish-readiness-contract";

import type { DesignChangeItem } from "./editor/design/design-changes";
import {
  askOtherDesignChanges,
  askPageStyles,
  lendPageSource,
  pageStyleItems,
  type OtherDesignChanges,
  type PageStyleChanges,
} from "./page-style-question";
import {
  askReadiness,
  consequenceFor,
  DependencyRows,
  keyOf,
  listedOrder,
  publishWithPage,
  STYLE_PART_WORDS,
  StylePart,
  stylesChosen,
  withheldParts,
  type ChosenWithPage,
  type PublishSubject,
} from "./publish-offer-parts";
import { PUBLISHING_ACTIONS } from "./publishing-actions";
import { useTemplatePublishQuestion } from "./template-publish-question";

// Where they were first written, for the modules that import them from here.
export {
  askReadiness,
  publishChosen,
  type PublishSubject,
} from "./publish-offer-parts";

/**
 * The author's answer: the page alone as far as its components go, or with
 * those chosen, and with each the design changes chosen to go too.
 */
export type PublishChoice =
  | { kind: "cancel" }
  | { kind: "only"; styles?: readonly DesignChangeItem[] }
  | {
      kind: "with";
      dependencies: readonly UnpublishedDependency[];
      styles?: readonly DesignChangeItem[];
    };

/** What the hook is asked about, read when a publish starts. */
export interface PublishOfferInput {
  /** The block documents the publish will store. */
  readonly documents: () => readonly unknown[];
  /** The Layout the page names, or null. */
  readonly layout: string | null;
  /** Whether the page is drawn inside the site's default Layout instead. */
  readonly siteDefault?: boolean;
  readonly subject: PublishSubject;
  /**
   * Whether this surface asks. False for every blocks field of a form but
   * the one that asks for all of them (see `useFormPublishOffer`).
   */
  readonly enabled?: boolean;
  /**
   * The document's form, by which the design changes on the shared styles
   * the page draws with are found (`page-style-question`). Without it,
   * nothing is asked about them.
   */
  readonly form?: object;
  /** The components the documents place, as the editor has read them. */
  readonly components?: () => ComponentLookup;
}

/** No components, for a surface that has read none. */
const NO_COMPONENTS: ComponentLookup = new Map();

/**
 * How many times one publish asks, the draft having changed while it was
 * asked about. A draft still changing after this many is refused rather than
 * published unasked.
 */
const MAX_ASKS = 3;

/** The readiness request for the draft as it is now. */
function readinessRequest(input: PublishOfferInput): PublishReadinessRequest {
  return {
    documents: input.documents(),
    layout: input.layout,
    // Sent only when it applies, so a request names what it asks about.
    ...(input.siteDefault === true ? { siteDefault: true } : {}),
  };
}

/**
 * Ask before a publish, and return the dialog that asks.
 *
 * The returned element renders nothing until a publish needs the question;
 * place it anywhere inside the document editor.
 */
export function usePublishOffer(input: PublishOfferInput): JSX.Element {
  const { ask, dialog } = usePublishAsk(input.subject);
  const template = useTemplatePublishQuestion();
  const identity = useDocumentIdentity();
  const latest = useRef(input);
  useEffect(() => {
    latest.current = input;
  });
  // What this question publishes, lent by the one surface of the form that
  // asks, so the site's design changes offer leaves the page's styles to it.
  const { form } = input;
  const asking = input.enabled !== false;
  useEffect(() => {
    if (form === undefined || !asking) return undefined;
    return lendPageSource(form, {
      documents: () => latest.current.documents(),
      components: () => latest.current.components?.() ?? NO_COMPONENTS,
    });
  }, [form, asking]);

  useBeforeDocumentAction(async (action, store) => {
    if (!PUBLISHING_ACTIONS.has(action)) return;
    if (latest.current.enabled === false) return;
    // A template's publish first says what it does to its collection's
    // entries, from its own dry run, on every press, before anything is
    // stored: whether the press publishes at once or opens the choice of
    // what goes live. Called off, nothing is published.
    const templateId = templateBeingPublished(
      latest.current.documents(),
      identity
    );
    if (templateId !== null) await template.ask(templateId, "");
    // Asked right before the page goes live, and only then: a Publish that
    // stores the work and opens the choice of what goes live instead asks
    // there (`PublishOfferSection`), so one press asks once.
    store.beforeGoingLive(async live => {
      const { subject } = latest.current;
      // The form stays editable while the server answers, and the store
      // writes the draft as it is when it writes: an edit made meanwhile was
      // not asked about, so the draft is asked about again until the answer
      // is about the one stored.
      for (let asked = 0; asked < MAX_ASKS; asked++) {
        const request = readinessRequest(latest.current);
        const askedAbout = JSON.stringify(request);
        const unchanged = () =>
          JSON.stringify(readinessRequest(latest.current)) === askedAbout;
        // The design changes on the styles it draws with are read with the
        // parts it places, about the same documents.
        const [readiness, styles] = await Promise.all([
          askReadiness(request),
          askPageStyles(latest.current.form, () => request.documents),
        ]);
        // An answer about a draft since edited is not put to the author.
        if (!unchanged()) continue;
        const choice = await ask(readiness, styles);
        // The site's other waiting design changes, asked after this question
        // and published with its answer once both are in: called off at
        // either, nothing is published. It leaves out exactly the changes
        // this question named, so one this question could not read is
        // asked about there rather than nowhere.
        const others = await askOtherDesignChanges(
          latest.current.form,
          pageStyleItems(styles)
        );
        // Nothing goes live for a store a failed write will refuse: the page
        // would stay as it was while its parts went live without it.
        if (!(await live.writesSettled())) return;
        // Compared before any part is published, so a draft asked about
        // again, or refused, has put nothing live without its page.
        if (!unchanged()) continue;
        await publishWithPage(
          chosenWithPage(choice, readiness, styles, others),
          subject
        );
        // Made again just before the write, after the steps that run after
        // this one and the writes the store waits for: a change in that time
        // runs this again, about the draft as it is.
        live.checkBeforeWrite(unchanged);
        return;
      }
      throw new Error(
        `This ${subject} kept changing while it was checked, so it wasn't published. Publish again once you've finished editing.`
      );
    });
  });

  return (
    <>
      {dialog}
      {template.dialog}
    </>
  );
}

/**
 * What `choice` and the answer about the site's other design changes put
 * live with the page, as one publish puts it: every design change chosen in
 * either, published together.
 */
function chosenWithPage(
  choice: PublishChoice | null,
  readiness: PublishReadinessResponse | null,
  styles: PageStyleChanges | null,
  others: OtherDesignChanges | null = null
): ChosenWithPage {
  const answered = choice === null || choice.kind === "cancel" ? null : choice;
  return {
    design: designChosen(answered?.styles ?? [], styles, others),
    parts: answered?.kind === "with" ? answered.dependencies : [],
    readiness,
  };
}

/**
 * The design changes the page's answer chose, `fromPage`, with those chosen
 * in the answer about the site's others, and how to publish them: null when
 * neither chose one.
 */
function designChosen(
  fromPage: readonly DesignChangeItem[],
  styles: PageStyleChanges | null,
  others: OtherDesignChanges | null
): ChosenWithPage["design"] {
  const items = [...fromPage, ...(others?.items ?? [])];
  const publish = styles?.publish ?? others?.publish;
  return publish === undefined || items.length === 0
    ? null
    : { items, publish };
}

/**
 * The saved template this publish stores, by id: a document of kind
 * `template` in a saved entry. Null for any other document, and for a
 * template not saved yet, which has no dry run to ask.
 */
function templateBeingPublished(
  documents: readonly unknown[],
  identity: ReturnType<typeof useDocumentIdentity>
): string | null {
  const [first] = documents;
  const isTemplate =
    typeof first === "object" &&
    first !== null &&
    (first as { kind?: unknown }).kind === "template";
  return isTemplate && identity?.documentId !== undefined
    ? identity.documentId
    : null;
}

/** Nothing a page places is unpublished: the parts of a question about styles alone. */
const NO_PARTS: PublishReadinessResponse = { dependencies: [], missing: 0 };

/** Whether a readiness answer names anything the page places that isn't live. */
function namesParts(readiness: PublishReadinessResponse | null): boolean {
  return (
    readiness !== null &&
    (readiness.dependencies.length > 0 || readiness.missing > 0)
  );
}

/**
 * The question asked before a publish, and the dialog that asks it: `ask`
 * puts it when the readiness answer, or the design changes on the styles
 * the page draws with, call for one, and answers the author's choice, or
 * null when there was nothing to ask; called off, it throws.
 */
function usePublishAsk(subject: PublishSubject): {
  ask: (
    readiness: PublishReadinessResponse | null,
    styles?: PageStyleChanges | null
  ) => Promise<PublishChoice | null>;
  dialog: JSX.Element;
} {
  const [question, setQuestion] = useState<{
    readiness: PublishReadinessResponse;
    styles: PageStyleChanges | null;
    answer: (choice: PublishChoice) => void;
  } | null>(null);
  const ask = useCallback(
    async (
      readiness: PublishReadinessResponse | null,
      styles: PageStyleChanges | null = null
    ): Promise<PublishChoice | null> => {
      const parts = namesParts(readiness) ? readiness : null;
      if (parts === null && styles === null) return null;
      const choice = await new Promise<PublishChoice>(answer => {
        setQuestion({ readiness: parts ?? NO_PARTS, styles, answer });
      });
      setQuestion(null);
      if (choice.kind === "cancel") {
        throw new DOMException("Publishing was cancelled.", "AbortError");
      }
      return choice;
    },
    []
  );
  return {
    ask,
    dialog: (
      <PublishOfferDialog
        readiness={question?.readiness ?? null}
        styles={question?.styles ?? null}
        subject={subject}
        onAnswer={choice => question?.answer(choice)}
      />
    ),
  };
}

/** The question asked before publishing a document stored by its own session. */
export interface PublishQuestion {
  /**
   * Ask about the unpublished parts `documents` place, publishing those the
   * author chooses with them. Throws when the author calls the publish off,
   * so nothing goes live, and, when `stillMay` says the document may no
   * longer be written once the author answered, before any part is published.
   */
  readonly offer: (
    documents: readonly unknown[],
    stillMay?: () => boolean
  ) => Promise<void>;
  /** The question, to be drawn anywhere inside the editor. */
  readonly dialog: JSX.Element;
}

/**
 * The same question for a document published through its own session
 * rather than the form's actions: a header or footer edited in place.
 */
export function usePublishQuestion(subject: PublishSubject): PublishQuestion {
  const { ask, dialog } = usePublishAsk(subject);
  const offer = useCallback(
    async (
      documents: readonly unknown[],
      stillMay?: () => boolean
    ): Promise<void> => {
      const readiness = await askReadiness({ documents, layout: null });
      const choice = await ask(readiness);
      // Its parts go live only with it: a document no longer to be written
      // (its lock taken meanwhile) takes none of them live.
      if (stillMay !== undefined && !stillMay()) {
        throw new Error(
          `This ${subject} can no longer be published from here, so nothing it uses was published either.`
        );
      }
      await publishWithPage(chosenWithPage(choice, readiness, null), subject);
    },
    [ask, subject]
  );
  return { offer, dialog };
}

/**
 * The blocks documents of the document being edited, but the field at
 * `except`'s: every blocks field the form stores, read from its fields and
 * values rather than from which fields are drawn. A field in a collapsed row,
 * or beside the one a full-screen editor draws, is stored by a publish too.
 * Null outside a document editor.
 */
export function useBlocksDocuments(): ((except?: string) => unknown[]) | null {
  const read = useDocumentFieldsOfType(BLOCKS_TYPE);
  return useMemo(
    () =>
      read === null
        ? null
        : (except?: string) =>
            read()
              .filter(field => field.path !== except)
              .map(field => field.value),
    [read]
  );
}

/**
 * The blocks fields of each form, by name, so one Publish asks one question
 * about all of them, asked by the first registered.
 */
interface FormFields {
  readonly values: Map<string, () => unknown>;
  readonly listeners: Set<() => void>;
}

const formFields = new WeakMap<object, FormFields>();

function fieldsOf(form: object): FormFields {
  let fields = formFields.get(form);
  if (fields === undefined) {
    fields = { values: new Map(), listeners: new Set() };
    formFields.set(form, fields);
  }
  return fields;
}

/**
 * The publish question for a blocks field on an entry form.
 *
 * A form may hold several blocks fields, and each mounts this. They register
 * with their form, and the first registered asks, once, about every blocks
 * field the form stores, drawn or not (`useBlocksDocuments`); the others
 * render nothing and let the publish through. A question per field would
 * show a part once per field, and cancelling a later one could leave parts
 * an earlier one published live beside a draft.
 */
export function useFormPublishOffer(input: {
  /** The form, the same object for every field on it (its `control`). */
  readonly form: object;
  readonly name: string;
  readonly value: () => unknown;
  readonly layout: string | null;
  readonly siteDefault?: boolean;
  readonly subject: PublishSubject;
  /** The components the form's documents place, as the field has read them. */
  readonly components?: () => ComponentLookup;
}): JSX.Element {
  const fields = fieldsOf(input.form);
  const stored = useBlocksDocuments();
  const value = useRef(input.value);
  useEffect(() => {
    value.current = input.value;
  });
  useEffect(() => {
    fields.values.set(input.name, () => value.current());
    for (const listener of fields.listeners) listener();
    return () => {
      fields.values.delete(input.name);
      for (const listener of fields.listeners) listener();
    };
  }, [fields, input.name]);
  const asking = useSyncExternalStore(
    listener => {
      fields.listeners.add(listener);
      return () => fields.listeners.delete(listener);
    },
    () => fields.values.keys().next().value === input.name,
    // On the server no field has registered yet, and none asks; the client
    // elects the first once its effects run.
    () => false
  );
  // Inside the form body a document view shows (the page editor's Details),
  // the view asks this question before every publish itself: asked here too,
  // it would be asked twice.
  const inView = useDocumentDetails() !== null;
  return usePublishOffer({
    // Outside a document editor, which names no fields, the fields drawn.
    documents: () =>
      stored === null
        ? [...fields.values.values()].map(read => read())
        : stored(),
    layout: input.layout,
    ...(input.siteDefault === undefined
      ? {}
      : { siteDefault: input.siteDefault }),
    subject: input.subject,
    enabled: asking && !inView,
    form: input.form,
    ...(input.components === undefined ? {} : { components: input.components }),
  });
}

/**
 * The dialog's heading: what the page places that isn't live, where
 * anything is, else the shared styles whose design changes aren't.
 */
function dialogHeading(
  readiness: PublishReadinessResponse,
  styles: PageStyleChanges | null,
  subject: PublishSubject
): string {
  if (namesParts(readiness) || styles === null) {
    return headingFor(readiness, subject);
  }
  return STYLE_PART_WORDS.heading(styles.items.length, subject);
}

/** What visitors will see meanwhile, of the parts and of the styles. */
function dialogConsequence(
  readiness: PublishReadinessResponse,
  styles: PageStyleChanges | null,
  subject: PublishSubject
): string {
  return [
    namesParts(readiness) ? consequenceFor(readiness, subject) : "",
    styles === null ? "" : STYLE_PART_WORDS.consequence(subject),
  ]
    .filter(part => part !== "")
    .join(" ");
}

/** The dialog's heading for what the page needs. */
function headingFor(
  readiness: PublishReadinessResponse,
  subject: PublishSubject
): string {
  const { components, layout } = withheldParts(readiness);
  if (components === 0 && !layout) {
    return readiness.missing === 1
      ? `This ${subject} uses a component that no longer exists`
      : `This ${subject} uses components that no longer exist`;
  }
  if (components === 0)
    return `This ${subject}'s header & footer isn't published`;
  const noun =
    components === 1 ? "1 component" : `${String(components)} components`;
  // Live, each named for a new setting only its unpublished changes have.
  const allNewSettings = readiness.dependencies.every(
    entry => entry.kind !== "component" || entry.newSettings === true
  );
  if (allNewSettings && !layout) {
    return `This ${subject} uses ${noun} with a new setting that ${
      components === 1 ? "isn't" : "aren't"
    } published`;
  }
  return layout
    ? `This ${subject}'s header & footer and ${noun} aren't published`
    : `This ${subject} uses ${noun} that ${
        components === 1 ? "isn't" : "aren't"
      } published`;
}

/** The dialog's heading and what visitors will see meanwhile. */
function OfferHeader({
  readiness,
  styles,
  subject,
}: {
  readiness: PublishReadinessResponse | null;
  styles: PageStyleChanges | null;
  subject: PublishSubject;
}): JSX.Element {
  return (
    // Left-aligned at every width, so the icon and the list below sit on one
    // edge.
    <AlertDialogHeader className="text-left sm:text-left">
      <AlertDialogTitle className="flex items-start gap-2">
        <TriangleAlert
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-warning"
        />
        <span>
          {readiness === null ? "" : dialogHeading(readiness, styles, subject)}
        </span>
      </AlertDialogTitle>
      <AlertDialogDescription>
        {readiness === null
          ? ""
          : dialogConsequence(readiness, styles, subject)}
      </AlertDialogDescription>
    </AlertDialogHeader>
  );
}

/** The shared styles' part of the question, named apart beside parts. */
function StylesInQuestion({
  styles,
  readiness,
  subject,
  publishToo,
  onPublishTooChange,
}: {
  styles: PageStyleChanges;
  readiness: PublishReadinessResponse | null;
  subject: PublishSubject;
  publishToo: boolean;
  onPublishTooChange: (publishToo: boolean) => void;
}): JSX.Element {
  return (
    <div className="space-y-2">
      {/* Named apart where the heading names the parts instead. */}
      {namesParts(readiness) ? (
        <p className="text-sm font-medium text-foreground">
          {STYLE_PART_WORDS.heading(styles.items.length, subject)}
        </p>
      ) : null}
      <StylePart
        styles={styles}
        subject={subject}
        publishToo={publishToo}
        onPublishTooChange={onPublishTooChange}
      />
    </div>
  );
}

/** "Publish both", or "Publish all" and how many, by the parts chosen. */
function bothOrAll(count: number): string {
  return count === 1 ? "Publish both" : `Publish all ${String(count + 1)}`;
}

/**
 * Cancel, the offer of the parts chosen, and the leading choice: the page
 * alone as far as its parts go, with the design changes chosen either way.
 */
function OfferFooter({
  subject,
  offered,
  chosen,
  chosenStyles,
  onAnswer,
  onlyLabel,
  withLabel = bothOrAll,
}: {
  subject: PublishSubject;
  /** Whether any part is offered to this author. */
  offered: boolean;
  chosen: readonly UnpublishedDependency[];
  chosenStyles: readonly DesignChangeItem[];
  onAnswer: (choice: PublishChoice) => void;
  onlyLabel?: string;
  withLabel?: (count: number) => string;
}): JSX.Element {
  const withStyles = chosenStyles.length > 0;
  const leading = withStyles
    ? STYLE_PART_WORDS.withThem(subject)
    : (onlyLabel ?? `Publish ${subject} only`);
  return (
    <AlertDialogFooter className="gap-2 sm:justify-between">
      {/* The dialog's own cancel, so it takes the first focus: Enter never
          publishes, and closing answers "cancel" through `onOpenChange`. */}
      <AlertDialogCancel className="mt-0">Cancel</AlertDialogCancel>
      <div className="flex flex-col-reverse gap-2 sm:flex-row">
        {offered ? (
          <Button
            type="button"
            variant="outline"
            disabled={chosen.length === 0}
            onClick={() =>
              onAnswer({
                kind: "with",
                dependencies: chosen,
                styles: chosenStyles,
              })
            }
          >
            {`${withLabel(chosen.length)}${withStyles ? " with design changes" : ""}`}
          </Button>
        ) : null}
        <Button
          type="button"
          onClick={() => onAnswer({ kind: "only", styles: chosenStyles })}
        >
          {leading}
        </Button>
      </div>
    </AlertDialogFooter>
  );
}

/**
 * The dialog. Exported for its tests and for the default-Layout choice, which
 * asks the same question before a Layout goes site-wide.
 */
export function PublishOfferDialog({
  readiness,
  styles = null,
  subject,
  onAnswer,
  onlyLabel,
  withLabel,
}: {
  /** What the page places that isn't live; null while nothing is asked. */
  readiness: PublishReadinessResponse | null;
  /** The design changes on the styles the page draws with, where any wait. */
  styles?: PageStyleChanges | null;
  subject: PublishSubject;
  onAnswer: (choice: PublishChoice) => void;
  /** The leading choice's words; "Publish {subject} only" by default. */
  onlyLabel?: string;
  /** The offer's words, given how many it would publish. */
  withLabel?: (count: number) => string;
}): JSX.Element {
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const [publishToo, setPublishToo] = useState(true);
  // A new question starts with everything the author may publish chosen.
  useEffect(() => {
    setUnchecked(new Set());
    setPublishToo(true);
  }, [readiness, styles]);

  const publishOrder = readiness?.dependencies ?? [];
  const offered = publishOrder.filter(entry => entry.mayPublish);
  const chosen = offered.filter(entry => !unchecked.has(keyOf(entry)));

  return (
    <AlertDialog
      open={readiness !== null}
      onOpenChange={open => {
        if (!open) onAnswer({ kind: "cancel" });
      }}
    >
      <AlertDialogContent className="max-w-lg">
        <OfferHeader readiness={readiness} styles={styles} subject={subject} />
        <DependencyRows
          entries={listedOrder(publishOrder)}
          unchecked={unchecked}
          onUncheckedChange={setUnchecked}
        />
        {styles === null ? null : (
          <StylesInQuestion
            styles={styles}
            readiness={readiness}
            subject={subject}
            publishToo={publishToo}
            onPublishTooChange={setPublishToo}
          />
        )}
        <OfferFooter
          subject={subject}
          offered={offered.length > 0}
          chosen={chosen}
          // The design changes go with whichever choice the author makes.
          chosenStyles={stylesChosen(styles, publishToo)}
          onAnswer={onAnswer}
          {...(onlyLabel === undefined ? {} : { onlyLabel })}
          {...(withLabel === undefined ? {} : { withLabel })}
        />
      </AlertDialogContent>
    </AlertDialog>
  );
}
