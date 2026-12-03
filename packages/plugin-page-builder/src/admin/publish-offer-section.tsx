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
 * A stored read names each blocks field at top level or through named groups
 * (`hero.body`), as the server's read does: a field in a repeater's rows is
 * not asked about here, and the server still says afterwards what went live
 * without its parts. Which of the fields go live in the parts chosen is not
 * told apart: each is read in each chosen language, which asks about a field
 * kept once for every language with them, never too little.
 *
 * @module admin/publish-offer-section
 */
import {
  useBeforePublishParts,
  useDocumentFieldsOfType,
  usePublishPartsSection,
  type PublishPartsChosen,
  type PublishPartsDocument,
  type PublishPartsSection,
  type PublishPartsSectionProps,
} from "@nextlyhq/plugin-sdk/admin";
import { Checkbox, Spinner } from "@nextlyhq/ui";
import { TriangleAlert } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type RefObject,
} from "react";

import { BLOCKS_TYPE } from "../fields/blocks-type";
import type {
  PublishReadinessResponse,
  PublishReadinessStoredRequest,
  UnpublishedDependency,
} from "../publish-readiness-contract";

import {
  consequenceFor,
  DependencyRows,
  keyOf,
  listedOrder,
  publishChosen,
  reportLeftUnpublished,
  requestReadiness,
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
  /** The Layout the page names, or null. */
  readonly layout: string | null;
  /** Whether the page is drawn inside the site's default Layout instead. */
  readonly siteDefault?: boolean;
  readonly subject: PublishSubject;
}

/**
 * The fields a stored read can name: those through no repeater's rows, whose
 * steps are row numbers. Each once.
 */
export function storableFields(
  fields: readonly StorableField[]
): StorableField[] {
  const byPath = new Map<string, StorableField>();
  for (const field of fields) {
    if (field.path.split(".").some(step => /^\d+$/.test(step))) continue;
    if (!byPath.has(field.path)) {
      byPath.set(field.path, {
        path: field.path,
        perLanguage: field.perLanguage,
      });
    }
  }
  return [...byPath.values()];
}

/**
 * The readiness request for a publish of `chosen`, or null when it moves
 * nothing a blocks field stores: the fields kept per language where a
 * language is chosen, and those kept once for every language, with the
 * Layout the page names, where the shared fields are.
 */
export function storedReadinessRequest(
  source: OfferSectionSource,
  document: PublishPartsDocument,
  chosen: PublishPartsChosen
): PublishReadinessStoredRequest | null {
  const storable = source.fields();
  const fields =
    chosen.locales.length === 0
      ? []
      : storable.filter(field => field.perLanguage).map(field => field.path);
  const sharedFields = chosen.shared
    ? storable.filter(field => !field.perLanguage).map(field => field.path)
    : [];
  if (fields.length === 0 && sharedFields.length === 0) return null;
  return {
    stored:
      document.kind === "collection"
        ? { collection: document.slug, id: document.id }
        : { single: document.slug },
    fields,
    ...(sharedFields.length === 0 ? {} : { sharedFields }),
    // Read only where a field kept per language is.
    locales: fields.length === 0 ? [] : chosen.locales,
    // The page's Layout is one of its shared fields, going live with them.
    layout: chosen.shared ? source.layout : null,
    // Sent only when it applies, so a request names what it asks about.
    ...(chosen.shared && source.siteDefault === true
      ? { siteDefault: true }
      : {}),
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
export function sectionHeading(
  readiness: PublishReadinessResponse,
  request: PublishReadinessStoredRequest,
  subject: PublishSubject
): string {
  const users = usersOf(request);
  const components = readiness.dependencies.filter(
    entry => entry.kind === "component"
  ).length;
  const layout = readiness.dependencies.some(entry => entry.kind === "layout");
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
    .map(entry => `${keyOf(entry)}:${String(entry.mayPublish)}`)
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

/** The section, drawn with the parts as chosen. */
function OfferSection({
  source,
  document,
  locales,
  shared,
}: PublishPartsSectionProps & {
  source: RefObject<OfferSectionSource>;
}): JSX.Element | null {
  const headingId = useId();
  const publishId = useId();
  const request = storedReadinessRequest(source.current, document, {
    locales,
    shared,
  });
  const key = request === null ? null : JSON.stringify(request);
  const [drawn, setDrawn] = useState<{
    key: string;
    answer: Answer;
  } | null>(null);
  const asked = useRef<Asked | null>(null);
  const [choice, setChoice] = useState<Chosen>({
    publishThem: true,
    unchecked: new Set(),
  });
  const latestChoice = useRef(choice);
  useEffect(() => {
    latestChoice.current = choice;
  });

  // Asked again whenever the parts chosen change; an answer about parts no
  // longer chosen is never drawn.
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

  // A new answer starts with everything the author may publish chosen.
  const shownAnswer = drawn?.key === key ? drawn.answer : null;
  const readiness =
    shownAnswer?.status === "found" ? shownAnswer.readiness : null;
  useEffect(() => {
    setChoice({ publishThem: true, unchecked: new Set() });
  }, [readiness]);

  useBeforePublishParts(async sent => {
    const sentRequest = storedReadinessRequest(source.current, document, sent);
    if (sentRequest === null) return;
    const sentKey = JSON.stringify(sentRequest);
    // Waited for while it is on its way: the Confirm is held meanwhile.
    const before =
      asked.current?.key === sentKey ? await asked.current.answer : null;
    // Parts the author never saw an answer about are asked about first.
    if (before === null) {
      const found = await answerTo(sentRequest);
      asked.current = { key: sentKey, answer: Promise.resolve(found) };
      setDrawn({ key: sentKey, answer: found });
      if (found.status === "found" && found.readiness.dependencies.length > 0) {
        throw new DOMException("Check what goes live with it.", "AbortError");
      }
      return;
    }
    // An answer that could not be had publishes as chosen, as the section
    // said it would.
    if (before.status !== "found") return;
    // Asked again: what is stored may have changed since it was drawn.
    const again = await answerTo(sentRequest);
    const now = again.status === "found" ? again.readiness : before.readiness;
    if (partsOf(now) !== partsOf(before.readiness)) {
      const changed: Answer = {
        status: "found",
        readiness: now,
        changed: true,
      };
      asked.current = { key: sentKey, answer: Promise.resolve(changed) };
      setDrawn({ key: sentKey, answer: changed });
      throw new DOMException("What goes live with it changed.", "AbortError");
    }
    const parts = chosenParts(now, latestChoice.current);
    if (parts.length === 0) return;
    const result = await publishChosen(parts);
    reportLeftUnpublished(result, now, source.current.subject);
  });

  if (request === null || shownAnswer === null) return null;
  const users = usersOf(request);
  if (shownAnswer.status === "asking") {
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
  if (shownAnswer.status === "failed") {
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
  const found = shownAnswer.readiness;
  if (found.dependencies.length === 0 && found.missing === 0) return null;
  const subject = source.current.subject;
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
      {shownAnswer.changed ? (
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
          setChoice(previous => ({
            ...previous,
            unchecked: change(previous.unchecked),
          }));
        }}
        disabled={!choice.publishThem}
      />
      {offered.length === 0 ? null : (
        <div className="flex items-center gap-2">
          <Checkbox
            id={publishId}
            checked={choice.publishThem}
            onCheckedChange={checked => {
              setChoice(previous => ({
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
 * Ask the publish question in "Choose what to publish…" while `enabled`,
 * about every blocks field the document stores. One section for the editor,
 * kept for as long as it is mounted, reading what it asks about when it asks.
 */
export function usePublishOfferSection(
  input: Omit<OfferSectionSource, "fields"> & { readonly enabled: boolean }
): void {
  const read = useDocumentFieldsOfType(BLOCKS_TYPE);
  const source = useRef<OfferSectionSource>({
    fields: () => [],
    layout: input.layout,
    subject: input.subject,
  });
  useEffect(() => {
    source.current = {
      fields: () => (read === null ? [] : storableFields(read())),
      layout: input.layout,
      ...(input.siteDefault === undefined
        ? {}
        : { siteDefault: input.siteDefault }),
      subject: input.subject,
    };
  });
  // Made once, so the dialog draws one section for the editor however often
  // it renders.
  const [section] = useState<PublishPartsSection>(
    () =>
      function PublishOfferSection(props: PublishPartsSectionProps) {
        return <OfferSection {...props} source={source} />;
      }
  );
  usePublishPartsSection(input.enabled && read !== null ? section : null);
}
