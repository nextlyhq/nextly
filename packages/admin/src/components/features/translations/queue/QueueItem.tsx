"use client";

/**
 * One queue item: a text of one document, under where it is ("Pages › About")
 * and the field it is in, its source beside the text being written, and the
 * two actions the run is made of — save and move on, or move on without
 * saving — with a way to the document's translation page in that language.
 *
 * A text inside a group, a repeater row or a component is written as the page
 * writes it: drawn inside its levels, alone, and saved with its container by
 * the page's own save.
 *
 * The editing machinery is the translation page's own (`useTranslationDocument`,
 * `useTranslationForm`, `TranslationFieldRow`), with one row in the form's send
 * list: a save is one changed field and where it came from, not the document
 * restated. What the item adds is the run — where the next item is, and what
 * asks when the translator leaves with words unsaved.
 *
 * The suggestion, the glossary terms and the language's style have their places
 * here and stand empty until those features exist, and the item is built so
 * they drop in without moving anything else.
 *
 * @module components/features/translations/queue/QueueItem
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type JSX,
  type ReactNode,
} from "react";
import { FormProvider } from "react-hook-form";

import { DocumentLockBanner } from "@admin/components/features/entries/EntryForm/DocumentLockBanner";
import {
  UnsavedChangesGuard,
  useLeaveWithoutWarning,
} from "@admin/components/features/entries/EntryForm/UnsavedChangesGuard";
import { VersionConflictDialog } from "@admin/components/features/entries/EntryForm/VersionConflictDialog";
import { EntryLocaleProvider } from "@admin/components/features/entries/EntryLocaleContext";
import type { FieldGate } from "@admin/components/features/entries/fields/field-admin-gates";
import { isRemovedFromCode } from "@admin/components/features/entries/removed-from-code-notice";
import { RemovedFromCodeNotice } from "@admin/components/features/entries/RemovedFromCodeNotice";
import type { LocaleTranslationMeta } from "@admin/components/features/entries/translation-meta";
import {
  languageStanding,
  saveReach,
  saveReachSentence,
} from "@admin/components/features/translations/page/language-standing";
import type {
  NestedText,
  TextLevel,
} from "@admin/components/features/translations/page/nested-text";
import { NestedTextLevel } from "@admin/components/features/translations/page/NestedTextLevel";
import { shownSource } from "@admin/components/features/translations/page/source-eligibility";
import { pageSources } from "@admin/components/features/translations/page/text-sources";
import {
  translationFields,
  translationFieldsInOneLanguage,
  type TranslationField,
} from "@admin/components/features/translations/page/translation-fields";
import { claimFrom } from "@admin/components/features/translations/page/translation-save";
import { TranslationCards } from "@admin/components/features/translations/page/TranslationCards";
import {
  TranslationFieldRow,
  useGateAround,
  type TranslationLanguage,
} from "@admin/components/features/translations/page/TranslationFieldRow";
import {
  unitAt,
  unitsByAddress,
} from "@admin/components/features/translations/page/units";
import { useClaimNotice } from "@admin/components/features/translations/page/useClaimNotice";
import {
  useTranslationDocument,
  type DocumentRow,
} from "@admin/components/features/translations/page/useTranslationDocument";
import { useTranslationForm } from "@admin/components/features/translations/page/useTranslationForm";
import { FieldSourceReview } from "@admin/components/features/translations/review/FieldSourceReview";
import {
  Alert,
  AlertDescription,
  Button,
  buttonVariants,
  Skeleton,
} from "@admin/components/ui";
import { Link } from "@admin/components/ui/link";
import { useDocumentTitle } from "@admin/hooks/useDocumentTitle";
import { useLocalization } from "@admin/hooks/useLocalization";
import { editsOffered, useUpdateAnswer } from "@admin/hooks/useUpdateAnswer";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import { translationAddress } from "@admin/lib/navigation/translation-address";
import { cn } from "@admin/lib/utils";
import type { TranslationUnit } from "@admin/services/translationUnits";

import type { QueueItemKey } from "./queue-items";
import { noteOf, placeOf, withoutNote, type ItemPlace } from "./queue-texts";
import { QueueContext } from "./QueueContext";
import { useItemRun } from "./useItemRun";
import {
  stillWritten,
  textFacts,
  useItemShape,
  useItemText,
  useSourceFacts,
} from "./useItemText";

/** What a reader who may look and not write is told, as the editor tells them. */
const READ_ONLY_FOR_READER =
  "Your access lets you view this, but not change it. If you need to change it, ask an admin.";

interface QueueItemProps {
  /** The field of the document being worked on. */
  item: QueueItemKey;
  /** The language being written, as the screen resolved it. */
  target: TranslationLanguage;
  /** The default language, which every field is translated from. */
  defaultLocale: string;
  /** The save took: the screen moves on and drops the item. */
  onSaved: () => void;
  /** The translator moved on without saving, any ask already made. */
  onSkipped: () => void;
  /** Whether the form holds unsaved words, for the screen's own ask. */
  onDirtyChange: (dirty: boolean) => void;
  /**
   * Where the item keeps its guard's own way of leaving without asking, so a
   * move the screen has already asked about (its own Discard) is not asked
   * about a second time.
   */
  leaveRef?: { current: (() => void) | undefined };
}

/**
 * The queue item at one text of one document: where it is and the field it is
 * in, as the queue's design heads it, over the text being written.
 */
export function QueueItem(props: QueueItemProps): JSX.Element {
  const { item } = props;
  return (
    <div className="@container/item flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <p className="text-xs text-muted-foreground">
          {`${item.collectionLabel} › ${item.title}`}
        </p>
        <h2 className="text-xl font-semibold">{item.fieldLabel}</h2>
      </header>
      <ItemBody {...props} />
    </div>
  );
}

/** The item's text, as far as it has been read. */
function ItemBody(props: QueueItemProps): JSX.Element {
  const { item, target } = props;
  const { read, state } = useItemRead(item, target);
  useDocumentTitle(`${item.title} — ${item.fieldLabel}`);
  const offersEdits = editsOffered(useUpdateAnswer(item.document.slug));

  if (state.kind === "failed") {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {apiErrorMessage(state.error, "The translation couldn't be loaded.")}
        </AlertDescription>
      </Alert>
    );
  }
  if (state.kind === "loading") {
    return (
      <div role="status" aria-label="Loading the translation">
        <Skeleton className="h-8 w-64 max-w-full" />
        <Skeleton className="mt-4 h-40 w-full" />
      </div>
    );
  }
  const { schema, written, units, set, place } = state;
  if (place === undefined) {
    return (
      <NotWrittenHere
        item={item}
        target={target}
        kept={keptElsewhere(set, item.field)}
        onSkipped={props.onSkipped}
      />
    );
  }
  const removed = isRemovedFromCode(schema.removed);
  const editor = (
    <LoadedItem
      // Another field, another document, or another language is another
      // form: the words typed, the version they began from and where a save
      // goes all belong to one language, and a form holding unsaved words is
      // never reset by a new read.
      key={formKeyOf(item, target)}
      item={item}
      target={target}
      defaultLocale={props.defaultLocale}
      schema={schema}
      live={read.live}
      written={written}
      units={units}
      translations={read.translations}
      place={place}
      removed={removed}
      offersEdits={offersEdits}
      readOnly={removed || !offersEdits}
      reload={read.reload}
      onSaved={props.onSaved}
      onSkipped={props.onSkipped}
      onDirtyChange={props.onDirtyChange}
      leaveRef={props.leaveRef}
    />
  );
  // The editor keeps its place whether or not the notice is above it, so a
  // notice coming or going never draws it afresh.
  return (
    <>
      {read.error !== null ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>
            {apiErrorMessage(
              read.error,
              "The translation couldn't be read again."
            )}{" "}
            What&rsquo;s shown is from the last read.
          </AlertDescription>
        </Alert>
      ) : null}
      {editor}
    </>
  );
}

/** The item's reads, as far as they have come. */
type ItemRead =
  | { kind: "failed"; error: unknown }
  | { kind: "loading" }
  | {
      kind: "ready";
      schema: NonNullable<ReturnType<typeof useTranslationDocument>["schema"]>;
      written: DocumentRow;
      units: readonly TranslationUnit[];
      set: ReturnType<typeof translationFields>;
      /** Where the item's text is; undefined where the item does not write it. */
      place: ItemPlace | undefined;
    };

/**
 * The document the item's text is in, read as the translation page reads it,
 * and where the text stands in it.
 *
 * Refused the read of every language, as a translator limited to the language
 * they write is, the item goes on without it: off the schema and this
 * language's own read, as the translation page does. The document's fields are
 * as its own set names them: the queue lists a text the server counted, and
 * the page's set is the one decision about where a text is written.
 */
function useItemRead(
  item: QueueItemKey,
  target: TranslationLanguage
): { read: ReturnType<typeof useTranslationDocument>; state: ItemRead } {
  const read = useTranslationDocument(item.document, target.code);
  const { schema, live, target: written, units } = read;
  const classifiedBy = live ?? written;
  const everyLanguage = live !== undefined;
  const set = useMemo(
    () =>
      schema === undefined || classifiedBy === undefined
        ? undefined
        : everyLanguage
          ? translationFields(schema.fields, classifiedBy)
          : translationFieldsInOneLanguage(schema.fields, classifiedBy),
    [schema, classifiedBy, everyLanguage]
  );
  const place = useMemo(
    () =>
      set === undefined || units === undefined
        ? undefined
        : placeOf(set, units, item.field),
    [set, units, item.field]
  );
  return { read, state: readState(read, set, place) };
}

/**
 * How far the item's reads have come. A failed read stands alone only where
 * there is nothing to draw; one that failed again over what was already read
 * keeps the editor, and the words typed in it, and is said above it.
 */
function readState(
  read: ReturnType<typeof useTranslationDocument>,
  set: ReturnType<typeof translationFields> | undefined,
  place: ItemPlace | undefined
): ItemRead {
  const { schema, target: written, units } = read;
  if (schema === undefined || written === undefined || units === undefined) {
    return read.error !== null
      ? { kind: "failed", error: read.error }
      : { kind: "loading" };
  }
  // Unknown yet whether every language was read or refused: waited for.
  if (read.isLoading || read.everyLanguage === undefined || set === undefined) {
    return { kind: "loading" };
  }
  return { kind: "ready", schema, written, units, set, place };
}

/** One form per text, document and language. */
function formKeyOf(item: QueueItemKey, target: TranslationLanguage): string {
  const document =
    item.document.kind === "single"
      ? item.document.slug
      : `${item.document.slug}:${item.document.id}`;
  return `${document}#${item.field}@${target.code}`;
}

/**
 * A text the item does not write: one translated on the page or in an editor
 * of its own, or one the reader cannot read here.
 */
function NotWrittenHere({
  item,
  target,
  kept,
  onSkipped,
}: {
  item: QueueItemKey;
  target: TranslationLanguage;
  kept: KeptElsewhere | undefined;
  onSkipped: () => void;
}): JSX.Element {
  if (kept !== undefined) {
    return (
      <TranslatedOnPage
        item={item}
        target={target}
        kept={kept}
        onSkipped={onSkipped}
      />
    );
  }
  return (
    <Alert>
      <AlertDescription>
        This field isn&rsquo;t one you can read here. It may have been removed
        from the collection, or your access may not include it.
      </AlertDescription>
    </Alert>
  );
}

/** How a field the item does not write is translated. */
type KeptElsewhere = "inside" | "own editor";

/**
 * Where the field named `name` is translated when it is not one value per
 * language: a container's texts are written one by one on the translation
 * page, and a field with an editor of its own is written there. Undefined
 * where the set does not name it at all.
 */
function keptElsewhere(
  set: ReturnType<typeof translationFields>,
  name: string
): KeptElsewhere | undefined {
  if (set.nested.some(field => field.name === name)) return "inside";
  if (set.elsewhere.some(field => field.name === name)) return "own editor";
  return undefined;
}

/**
 * A field the item does not write. Saving it here would send its whole value,
 * the rows and the values every language shares with it, so the item names
 * where it is translated, links to the document's translation page in the
 * language being written, and offers Skip.
 */
function TranslatedOnPage({
  item,
  target,
  kept,
  onSkipped,
}: {
  item: QueueItemKey;
  target: TranslationLanguage;
  kept: KeptElsewhere;
  onSkipped: () => void;
}): JSX.Element {
  return (
    <div>
      <p className="text-sm">
        {kept === "inside"
          ? `${item.fieldLabel} holds several texts, and they're translated one by one on the translation page.`
          : `${item.fieldLabel} is translated in an editor of its own, not in the queue. The translation page lists it.`}
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Link
          href={translationAddress(item.document, { target: target.code })}
          className={buttonVariants()}
        >
          Open on the translation page
        </Link>
        <Button type="button" variant="outline" onClick={onSkipped}>
          Skip
        </Button>
      </div>
    </div>
  );
}

/** What the loaded item carries, held so the editing pass renders once. */
interface LoadedItemProps extends QueueItemProps {
  schema: NonNullable<ReturnType<typeof useTranslationDocument>["schema"]>;
  /** Every language's read; undefined where the reader may read only one. */
  live: DocumentRow | undefined;
  written: DocumentRow;
  units: readonly TranslationUnit[];
  translations: Record<string, LocaleTranslationMeta> | undefined;
  place: ItemPlace;
  removed: boolean;
  offersEdits: boolean;
  readOnly: boolean;
  reload: () => Promise<DocumentRow | undefined>;
}

/** The loaded item: its sources, its form, and the run's actions. */
function LoadedItem(props: LoadedItemProps): JSX.Element {
  const {
    item,
    target,
    defaultLocale,
    schema,
    live,
    written,
    units,
    translations,
    place,
    removed,
    offersEdits,
    readOnly,
    reload,
    onSaved,
    onSkipped,
    onDirtyChange,
  } = props;
  const site = useLocalization();
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const pane = useFocusOnText();
  // The guard's own leave, handed up by the child the guard wraps (see
  // `GuardLeave`): the saves that move the run on are made up here.
  const leaveGuard = useLeaveRef(props.leaveRef);

  const facts = useSourceFacts(site, target, live, translations, schema);
  const listed = useMemo(() => unitsByAddress(units), [units]);
  const { rows, nested } = useItemShape(place);

  const claimOf = claimsOf({
    listed,
    facts,
    nested,
    chosen,
    defaultLocale,
    everyLanguage: live !== undefined,
    readRows: () => editing.form.getValues(),
  });
  const editing = useTranslationForm({
    document: item.document,
    target,
    fields: schema.fields,
    // One field in the send list, or the one container the text is in: the
    // save is what changed plus the version it was read at, and nothing else
    // of the document moves.
    rows,
    nested,
    written,
    claimOf,
    reload,
  });
  const { form } = editing;
  // The page's own answers about a text's values and sources, read off the
  // rows the form holds.
  const own = pageSources({ facts, nested, readRows: form.getValues });

  // The text being written, and what the server and the page say of it.
  const { text, shownLevel, keptUnlisted } = useItemText({
    place,
    nested,
    written,
    form,
    listed,
    path: item.field,
    dirty: editing.isDirty,
  });
  const recorded = recordedFields(translations, target);
  const { unit, eligible, outOfDate, rowReadOnly } = textFacts({
    place,
    text,
    path: item.field,
    listed,
    shownRows: form.getValues(),
    eligibleFor: own.eligibleFor,
    recorded,
    readOnly,
  });
  const shown = shownSource(eligible, chosen, defaultLocale);

  useReportDirty(editing.isDirty, onDirtyChange);

  const run = useItemRun({
    editing,
    rows,
    nested,
    claimOf,
    stillThere: () =>
      stillWritten({ place, nested, written, form, listed, path: item.field }),
    leaveGuard,
    onSaved,
  });

  const review = reviewOf({
    item,
    place,
    text,
    unit,
    target,
    languageOf: code => languageOf(site, code),
    recorded,
    isSaving: editing.isSaving,
    reload,
    onKept: run.keptAndMoveOn,
  });
  // The row as the item draws it, for a field of its own or a text inside a
  // container, with the gate the levels around it pass down.
  const drawRow = (
    drawn: TranslationField,
    around?: { basePath: string; inherited: FieldGate }
  ) => (
    <ItemRow
      key={drawn.name}
      row={{ ...drawn, field: withoutNote(drawn.field) }}
      {...around}
      target={target}
      unit={unit}
      shown={shown}
      eligible={eligible}
      values={own.valuesAt(drawn.name)}
      outOfDate={outOfDate}
      readOnly={rowReadOnly}
      languageOf={code => languageOf(site, code)}
      labelOf={code => labelOfCode(site, code)}
      onSourceChange={setChosen}
      review={review}
    />
  );

  const reach = reachOf(schema, translations, target, live);
  const claimNotice = useClaimNotice(item.document, idOf(written));

  return (
    <UnsavedChangesGuard
      isDirty={editing.isDirty}
      busy={editing.isSaving}
      language={target.label}
    >
      <GuardLeave to={leaveGuard} />
      <div className="flex flex-col gap-6 @3xl/item:flex-row">
        <div ref={pane} className="@container/cards min-w-0 flex-1">
          {/* Said once, where the focus has landed: what is now being edited. */}
          <p aria-live="polite" className="sr-only">
            {`Editing ${item.fieldLabel} of ${item.title}, ${target.label}`}
          </p>
          <ItemForm
            form={form}
            item={item}
            target={target}
            source={shown}
            defaultLocale={defaultLocale}
            labelOf={code => labelOfCode(site, code)}
            readOnly={rowReadOnly}
            busy={editing.isSaving}
            onSave={() => void run.saveAndNext()}
          >
            <ItemTextBody
              text={text}
              place={place}
              shownLevel={shownLevel}
              drawRow={drawRow}
            />
          </ItemForm>

          <ItemNotices
            keptUnlisted={keptUnlisted}
            omitted={run.omitted}
            removed={removed}
            offersEdits={offersEdits}
            schema={schema}
            item={item}
            claimNotice={claimNotice}
          />

          <ItemActions
            busy={run.busy}
            saveDisabled={rowReadOnly}
            onSave={() => void run.saveAndNext()}
            onSkip={onSkipped}
            editorHref={translationAddress(item.document, {
              target: target.code,
            })}
            reach={reach}
          />
          <UnchangedStatus shown={run.unchangedShown} outOfDate={outOfDate} />

          <VersionConflictDialog
            conflict={editing.conflict}
            keepsRecoveryPoints={false}
            compareHref={null}
            onLoadCurrent={editing.loadCurrent}
            onSaveAnyway={run.saveAnywayAndNext}
          />
        </div>
        <QueueContext note={noteOf(text)} language={target} />
      </div>
    </UnsavedChangesGuard>
  );
}

/**
 * The page's review, under an out-of-date field: a translation that is still
 * right is marked reviewed from here, with no edit made for it. A text inside a
 * container is reviewed by the path its record is kept by, as the page reviews
 * it, and only where the server lists it.
 */
function reviewOf(args: {
  item: QueueItemKey;
  place: ItemPlace;
  text: TranslationField | undefined;
  unit: TranslationUnit | undefined;
  target: TranslationLanguage;
  languageOf: (code: string) => TranslationLanguage;
  /** What is recorded of the language's fields, where it came from among it. */
  recorded: ReturnType<typeof recordedFields>;
  isSaving: boolean;
  reload: LoadedItemProps["reload"];
  onKept: () => void;
}): ComponentProps<typeof TranslationFieldRow>["review"] {
  const { text, unit, place } = args;
  if (text === undefined || (place.kind === "inside" && unit === undefined)) {
    return undefined;
  }
  const recordPath =
    unit === undefined || unit.path === text.name
      ? {}
      : { recordPath: unit.path };
  return state => (
    <FieldSourceReview
      document={args.item.document}
      field={text}
      {...recordPath}
      target={args.target}
      languageOf={args.languageOf}
      origin={args.recorded?.[text.name]?.origin}
      isSaving={args.isSaving}
      reload={args.reload}
      onKept={args.onKept}
      {...state}
    />
  );
}

/** What is recorded of the language's fields. */
function recordedFields(
  translations: LoadedItemProps["translations"],
  target: TranslationLanguage
) {
  return translations?.[target.code]?.fields;
}

/** The item's own leave, or the one the screen keeps for its own asks. */
function useLeaveRef(given: QueueItemProps["leaveRef"]): {
  current: (() => void) | undefined;
} {
  const own = useRef<(() => void) | undefined>(undefined);
  return given ?? own;
}

/**
 * The run's point: the next item's text is where the keyboard lands, and a
 * screen reader is told so, as a list a save advances by itself must say what
 * it advanced to.
 */
function useFocusOnText(): { current: HTMLDivElement | null } {
  const pane = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    pane.current
      ?.querySelector<HTMLElement>(
        '[data-slot="translation-target"] input, [data-slot="translation-target"] textarea, [data-slot="translation-target"] select'
      )
      ?.focus();
  }, []);
  return pane;
}

/** The screen's own ask reads this, before a selection or a skip moves on. */
function useReportDirty(
  dirty: boolean,
  onDirtyChange: (dirty: boolean) => void
): void {
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
}

/** Where a save of this language goes, said as the translation page says it. */
function reachOf(
  schema: LoadedItemProps["schema"],
  translations: LoadedItemProps["translations"],
  target: TranslationLanguage,
  live: DocumentRow | undefined
): string | undefined {
  const standing = languageStanding(
    translations,
    target.code,
    schema.hasStatus ? live?.status : undefined
  );
  return saveReachSentence(saveReach(schema, standing), schema, target.label);
}

/** The text the item writes, or why there is none to write. */
function ItemTextBody({
  text,
  place,
  shownLevel,
  drawRow,
}: {
  text: TranslationField | undefined;
  place: ItemPlace;
  shownLevel: TextLevel | undefined;
  drawRow: (
    drawn: TranslationField,
    around?: { basePath: string; inherited: FieldGate }
  ) => JSX.Element;
}): JSX.Element {
  if (text === undefined) {
    // The server listed a text the form no longer holds: its row was moved or
    // removed since it was read.
    return (
      <p className="text-sm text-muted-foreground">
        This text isn&rsquo;t in the document as it stands now. Its row may have
        been moved or removed since the list was read.
      </p>
    );
  }
  if (place.kind === "inside" && shownLevel !== undefined) {
    return (
      <ItemInside
        container={place.container}
        level={shownLevel}
        drawText={(drawn, gate) =>
          drawRow(
            { field: drawn.field, name: drawn.path, label: drawn.label },
            { basePath: drawn.basePath, inherited: gate }
          )
        }
      />
    );
  }
  return drawRow(text);
}

/** What stands between the text and the run's actions, each only when it holds. */
function ItemNotices({
  keptUnlisted,
  omitted,
  removed,
  offersEdits,
  schema,
  item,
  claimNotice,
}: {
  keptUnlisted: boolean;
  omitted: boolean;
  removed: boolean;
  offersEdits: boolean;
  schema: LoadedItemProps["schema"];
  item: QueueItemKey;
  claimNotice: ReturnType<typeof useClaimNotice>;
}): JSX.Element {
  return (
    <>
      {keptUnlisted ? (
        <Alert className="mt-4">
          <AlertDescription>
            The latest read of the document no longer lists this text: its row
            may have been moved or removed. Your words are kept here until you
            save or leave them.
          </AlertDescription>
        </Alert>
      ) : null}
      {omitted ? (
        <Alert variant="destructive" className="mt-4">
          <AlertDescription>
            Your text wasn&rsquo;t saved: its row was removed from the document
            after you opened it. Skip to go on.
          </AlertDescription>
        </Alert>
      ) : null}
      {removed ? (
        <div className="mt-4">
          <RemovedFromCodeNotice
            entity={{
              kind: item.document.kind,
              label: schema.label,
              slug: item.document.slug,
            }}
            state={schema.removed.removedFromCodeState}
          />
        </div>
      ) : null}
      {!removed && !offersEdits ? (
        <Alert className="mt-4">
          <AlertDescription>{READ_ONLY_FOR_READER}</AlertDescription>
        </Alert>
      ) : null}
      <DocumentLockBanner
        notice={claimNotice}
        onTakeOver={() => {}}
        onRequestAccess={() => {}}
        className="mt-4"
      />
    </>
  );
}

/** The run's actions: save and move on, move on, or open the editor. */
function ItemActions({
  busy,
  saveDisabled,
  onSave,
  onSkip,
  editorHref,
  reach,
}: {
  busy: boolean;
  /** The field's own verdict as well as the document's. */
  saveDisabled: boolean;
  onSave: () => void;
  onSkip: () => void;
  editorHref: string;
  reach: string | undefined;
}): JSX.Element {
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      {/* A field the server says may not be changed is drawn read-only, and
          its value is not sent. */}
      <Button type="button" disabled={saveDisabled || busy} onClick={onSave}>
        {busy ? "Saving…" : "Save and next"}
      </Button>
      <Button type="button" variant="outline" disabled={busy} onClick={onSkip}>
        Skip
      </Button>
      {/* The document's translation page in this language, where its other
          texts, its history and its publishing are. */}
      <Link
        href={editorHref}
        className={cn(buttonVariants({ variant: "link" }), "ml-auto")}
      >
        Open in the editor
      </Link>
      {reach !== undefined ? (
        <p className="text-xs text-muted-foreground">{reach}</p>
      ) : null}
    </div>
  );
}

/**
 * What a save says of where each text came from, asked as the save is made,
 * when the form's rows are there to read. The source is the one shown, which
 * is what the text on screen was made from; where the server named no sources,
 * the page's own answer chooses it.
 */
function claimsOf(args: {
  listed: ReturnType<typeof unitsByAddress>;
  facts: Parameters<typeof pageSources>[0]["facts"];
  nested: readonly TranslationField[];
  chosen: string | undefined;
  defaultLocale: string;
  /** Whether every language's values were read, as the page says of it. */
  everyLanguage: boolean;
  readRows: () => Readonly<Record<string, unknown>>;
}): (
  path: string
) => ReturnType<Parameters<typeof useTranslationForm>[0]["claimOf"]> {
  return path => {
    const unit = unitOf(args.listed, path, args.readRows());
    const eligible =
      unit?.sources?.map(({ locale }) => locale) ??
      pageSources(args).eligibleFor(path);
    const shown = shownSource(eligible, args.chosen, args.defaultLocale);
    return {
      name: unit?.path,
      claim: claimFrom(shown, unit, args.everyLanguage),
    };
  };
}

/** What a Save and next that found nothing changed says, while nothing has changed since. */
function UnchangedStatus({
  shown,
  outOfDate,
}: {
  shown: boolean;
  outOfDate: boolean;
}): JSX.Element {
  return (
    <p role="status" className="mt-2 text-sm text-muted-foreground">
      {!shown
        ? null
        : outOfDate
          ? "Nothing was changed, so nothing was saved. If the translation is still right, open What changed and keep it as it is; otherwise change it, or skip this field."
          : "Nothing was changed, so nothing was saved. Change the translation, or skip this field."}
    </p>
  );
}

/** The document's id as its lock is claimed by; a Single's is empty. */
function idOf(written: DocumentRow): string {
  return typeof written.id === "string" ? written.id : "";
}

/**
 * The item's form: the text's source beside it, in the language being
 * written, as the translation page draws one field.
 */
function ItemForm({
  form,
  item,
  target,
  source,
  defaultLocale,
  labelOf,
  readOnly,
  busy,
  onSave,
  children,
}: {
  form: ReturnType<typeof useTranslationForm>["form"];
  item: QueueItemKey;
  target: TranslationLanguage;
  /** The source shown, or none where the text has no source. */
  source: string | undefined;
  defaultLocale: string;
  labelOf: (code: string) => string;
  /** Enter in the text saves, but not for a read-only text, nor while saving. */
  readOnly: boolean;
  busy: boolean;
  onSave: () => void;
  children: ReactNode;
}): JSX.Element {
  const shownFrom = source ?? defaultLocale;
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!readOnly && !busy) onSave();
  };
  return (
    <EntryLocaleProvider
      // The value's direction is set on its control, so the field around it
      // keeps the page's own, as on the translation page.
      value={{
        locale: target.code,
        rtl: false,
        collectionLocalized: true,
        isNonDefaultLocale: true,
      }}
    >
      <FormProvider {...form}>
        <form
          aria-label={`${item.title}, ${target.label} translation`}
          onSubmit={onSubmit}
        >
          <TranslationCards
            paired={source !== undefined}
            source={shownFrom}
            sourceLabel={labelOf(shownFrom)}
            targetLabel={target.label}
          >
            {children}
          </TranslationCards>
        </form>
      </FormProvider>
    </EntryLocaleProvider>
  );
}

/**
 * A text inside a container, drawn in the levels that lead to it alone, under
 * the gates the unnamed groups around the container pass down, as the page
 * draws the container's texts.
 */
function ItemInside({
  container,
  level,
  drawText,
}: {
  container: TranslationField;
  level: TextLevel;
  drawText: (text: NestedText, gate: FieldGate) => ReactNode;
}): JSX.Element {
  const around = useGateAround(container.within);
  return (
    <NestedTextLevel level={level} inherited={around} drawText={drawText} />
  );
}

/**
 * The guard's own way of leaving without its question, handed to the item
 * that drew the guard. Only what the guard wraps can read it, while the
 * saves that move the run on are made above: so a child inside reads it and
 * keeps it where the item finds it.
 */
function GuardLeave({
  to,
}: {
  to: { current: (() => void) | undefined };
}): JSX.Element | null {
  const leave = useLeaveWithoutWarning();
  useEffect(() => {
    to.current = leave;
  }, [leave, to]);
  return null;
}

/** The unit of the text at `path`, of the rows the form holds. */
function unitOf(
  listed: ReturnType<typeof unitsByAddress>,
  path: string,
  shown: DocumentRow
): TranslationUnit | undefined {
  return unitAt(listed, path, shown);
}

/** A language as the item names and draws it, from the site's own list. */
function languageOf(
  site: ReturnType<typeof useLocalization>,
  code: string
): TranslationLanguage {
  return site.getLocale(code) ?? { code, label: code, rtl: false };
}

/** A language's name, as the site names it, or its code where it names none. */
function labelOfCode(
  site: ReturnType<typeof useLocalization>,
  code: string
): string {
  return site.getLocale(code)?.label ?? code;
}

interface ItemRowProps {
  row: TranslationField;
  /** Where a text inside a container stands, its condition read beside it. */
  basePath?: string;
  /** What a text inside a container inherits from the levels around it. */
  inherited?: FieldGate;
  target: TranslationLanguage;
  /** The server's answer for this field, where it named one. */
  unit: TranslationUnit | undefined;
  /** The source the item shows, or none where the field has no source. */
  shown: string | undefined;
  eligible: readonly string[];
  /** The text's value in each language read, as the page reads it. */
  values: Readonly<Record<string, unknown>>;
  outOfDate: boolean;
  readOnly: boolean;
  languageOf: (code: string) => TranslationLanguage;
  labelOf: (code: string) => string;
  onSourceChange: (code: string) => void;
  /** The page's review, drawn under the field where it is out of date. */
  review: ComponentProps<typeof TranslationFieldRow>["review"];
}

/** One field: its source beside it, its mark, and its empty slots. */
function ItemRow(props: ItemRowProps): JSX.Element {
  const {
    row,
    basePath,
    inherited,
    target,
    unit,
    shown,
    eligible,
    values,
    outOfDate,
    readOnly,
    languageOf,
    labelOf,
    onSourceChange,
    review,
  } = props;
  return (
    <TranslationFieldRow
      translated={row}
      basePath={basePath}
      inherited={inherited}
      target={target}
      source={
        shown === undefined
          ? undefined
          : {
              language: languageOf(shown),
              // The text as the server listed it — what a translation made
              // from it was made from — else the value beside the row.
              value:
                unit?.sources?.find(({ locale }) => locale === shown)?.value ??
                values[shown],
              eligible,
            }
      }
      labelOf={labelOf}
      onSourceChange={onSourceChange}
      outOfDate={outOfDate}
      readOnly={readOnly}
      // The suggestion slot stands empty until suggestions exist, and this is
      // where they land.
      suggestion={undefined}
      review={review}
    />
  );
}
