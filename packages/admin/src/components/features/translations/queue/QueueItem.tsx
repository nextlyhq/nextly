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
import {
  shownSource,
  type SourceFacts,
} from "@admin/components/features/translations/page/source-eligibility";
import {
  pageSources,
  textLevels,
} from "@admin/components/features/translations/page/text-sources";
import {
  translationFields,
  translationFieldsInOneLanguage,
  valuesPerLanguage,
  type TranslationField,
} from "@admin/components/features/translations/page/translation-fields";
import {
  changedRows,
  claimFrom,
} from "@admin/components/features/translations/page/translation-save";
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
import {
  levelTo,
  nestedTextOf,
  noteOf,
  placeOf,
  withoutNote,
  type ItemPlace,
} from "./queue-texts";
import { QueueContext } from "./QueueContext";

/** What a reader who may look and not write is told, as the editor tells them. */
const READ_ONLY_FOR_READER =
  "Your access lets you view this, but not change it. If you need to change it, ask an admin.";

/**
 * An item of a field of its own writes no container's texts, and one of a text
 * inside a container writes no field of its own. One array for every render:
 * the form derives its starting values from them, and a clean form is reset
 * whenever those change, so a new array per render would reset it each time.
 */
const NO_CONTAINERS: readonly TranslationField[] = [];
const NO_ROWS: readonly TranslationField[] = [];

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
  const read = useTranslationDocument(item.document, target.code);
  const { schema, live, target: written, units, translations } = read;
  useDocumentTitle(`${item.title} — ${item.fieldLabel}`);
  const offersEdits = editsOffered(useUpdateAnswer(item.document.slug));

  // Refused the read of every language, as a translator limited to the
  // language they write is, the item goes on without it: off the schema and
  // this language's own read, as the translation page does.
  const classifiedBy = live ?? written;
  const everyLanguage = live !== undefined;

  // The document's fields as its own set names them. The queue lists a text
  // the server counted; the page's set is the one decision about where a text
  // is written: a field with one value per language, or a text inside a
  // container. A field with an editor of its own is not written here.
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

  // A failed read stands alone only where there is nothing to draw. One that
  // failed again over what was already read keeps the editor, and the words
  // typed in it, and is said above it.
  if (
    read.error !== null &&
    (schema === undefined || written === undefined || units === undefined)
  ) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {apiErrorMessage(read.error, "The translation couldn't be loaded.")}
        </AlertDescription>
      </Alert>
    );
  }
  if (
    read.isLoading ||
    schema === undefined ||
    // Unknown yet whether every language was read or refused: waited for.
    read.everyLanguage === undefined ||
    written === undefined ||
    units === undefined ||
    set === undefined
  ) {
    return (
      <div role="status" aria-label="Loading the translation">
        <Skeleton className="h-8 w-64 max-w-full" />
        <Skeleton className="mt-4 h-40 w-full" />
      </div>
    );
  }
  if (place === undefined) {
    const kept = keptElsewhere(set, item.field);
    if (kept !== undefined) {
      return (
        <TranslatedOnPage
          item={item}
          target={target}
          kept={kept}
          onSkipped={props.onSkipped}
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
  const removed = isRemovedFromCode(schema.removed);
  const editor = (
    <LoadedItem
      // Another field, another document, or another language is another
      // form: the words typed, the version they began from and where a save
      // goes all belong to one language, and a form holding unsaved words is
      // never reset by a new read.
      key={`${item.document.kind === "single" ? item.document.slug : `${item.document.slug}:${item.document.id}`}#${item.field}@${target.code}`}
      item={item}
      target={target}
      defaultLocale={props.defaultLocale}
      schema={schema}
      live={live}
      written={written}
      units={units}
      translations={translations}
      place={place}
      removed={removed}
      offersEdits={offersEdits}
      readOnly={removed || !offersEdits}
      reload={read.reload}
      onSaved={props.onSaved}
      onSkipped={props.onSkipped}
      onDirtyChange={props.onDirtyChange}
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
  const [saving, setSaving] = useState(false);
  // A Save and next that found nothing changed: the item stays, and says so
  // until the translator changes something.
  const [unchanged, setUnchanged] = useState(false);
  const pane = useRef<HTMLDivElement | null>(null);
  // The guard's own leave, handed up by the child the guard wraps (see
  // `GuardLeave`): the saves that move the run on are made up here.
  const leaveGuard = useRef<(() => void) | undefined>(undefined);

  // The sources of the item's field, read the way the page reads them: the
  // server's list first, and where it names none, the languages' standing.
  const facts = useMemo<SourceFacts>(
    () => ({
      locales: site.locales,
      defaultLocale: site.defaultLocale,
      target: target.code,
      // No other language's values where the reader may read only this one.
      values: live === undefined ? {} : valuesPerLanguage(live),
      translations,
      hasStatus: schema.hasStatus,
      status: typeof live?.status === "string" ? live.status : undefined,
    }),
    [
      site.locales,
      site.defaultLocale,
      target.code,
      live,
      translations,
      schema.hasStatus,
    ]
  );
  const listed = useMemo(() => unitsByAddress(units), [units]);
  // Held across renders for the same reason as NO_CONTAINERS: the form's
  // checks are made from them.
  const rows = useMemo(
    () => (place.kind === "row" ? [place.row] : NO_ROWS),
    [place]
  );
  const nested = useMemo(
    () => (place.kind === "inside" ? [place.container] : NO_CONTAINERS),
    [place]
  );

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
    // Asked as the save is made, when the form's rows are there to read. The
    // source is the one shown, which is what the text on screen was made
    // from; where the server named no sources, nothing is said.
    claimOf: (path: string) => {
      const unit = unitOf(listed, path, editing.form.getValues());
      const shown = shownSource(
        unit?.sources?.map(({ locale }) => locale) ??
          pageSources({
            facts,
            nested,
            readRows: () => editing.form.getValues(),
          }).eligibleFor(path),
        chosen,
        defaultLocale
      );
      // Whether every language's values were read, as the page says of it.
      return {
        name: unit?.path,
        claim: claimFrom(shown, unit, live !== undefined),
      };
    },
    reload,
  });
  const { form } = editing;
  // The page's own answers about a text's values and sources, read off the
  // rows the form holds.
  const own = pageSources({ facts, nested, readRows: form.getValues });

  // The text being written: the field itself, or the text inside its
  // container whose unit is the item's, found through the form's rows, since
  // the server names a row by its id and the form by its place.
  const shownRows = form.getValues();
  const level =
    place.kind === "inside"
      ? textLevels(nested, written, form).get(place.container.name)
      : undefined;
  const inside =
    place.kind === "inside"
      ? nestedTextOf(level, listed, shownRows, item.field)
      : undefined;
  const text: TranslationField | undefined =
    place.kind === "row"
      ? place.row
      : inside === undefined
        ? undefined
        : { field: inside.field, name: inside.path, label: inside.label };
  const path = text?.name ?? item.field;

  // Asked of the rows the form holds, so the answer and the save are made of
  // the same shapes: a repeater's unit is found through its row's id.
  const unit = text === undefined ? undefined : unitOf(listed, path, shownRows);
  const eligible =
    unit?.sources?.map(({ locale }) => locale) ?? own.eligibleFor(path);
  const shown = shownSource(eligible, chosen, defaultLocale);
  // Recorded of a field of its own; a text inside a container is told by its
  // unit, as the page tells it.
  const isOutOfDate =
    place.kind === "row" &&
    translations?.[target.code]?.fields?.[place.row.name]?.outOfDate === true;
  const outOfDate = unit === undefined ? isOutOfDate : unit.outOfDate === true;
  const rowReadOnly = readOnly || text === undefined || unit?.canEdit === false;

  // The screen's own ask reads this, before a selection or a skip moves on.
  useEffect(() => {
    onDirtyChange(editing.isDirty);
    return () => onDirtyChange(false);
  }, [editing.isDirty, onDirtyChange]);

  // The run's point: the next item's field is where the keyboard lands, and a
  // screen reader is told so — a list a save advances by itself must say what
  // it advanced to.
  useEffect(() => {
    const at = pane.current;
    if (at === null) return;
    at.querySelector<HTMLElement>(
      '[data-slot="translation-target"] input, [data-slot="translation-target"] textarea, [data-slot="translation-target"] select'
    )?.focus();
  }, []);

  const saveAndNext = async () => {
    setSaving(true);
    setUnchanged(false);
    try {
      // Asked before the save, of the values it is about to read: a form with
      // nothing changed answers true without sending anything, and an item
      // nothing was saved for is still work, so it stays.
      const nothingChanged =
        changedRows(rows, form.getValues(), form.formState.defaultValues ?? {})
          .length === 0 &&
        !nested.some(({ name }) => form.getFieldState(name).isDirty);
      // False is a save that did not happen: fields held to their rules, or
      // words typed while it was on its way. The item stays; the form has
      // said what is wrong.
      const settled = await editing.save();
      if (!settled) return;
      if (nothingChanged) {
        setUnchanged(true);
        return;
      }
      // The save answered the guard's question, and the move it makes comes
      // in this same breath: said first, because the guard still reads the
      // form as the dirty one it last drew, and would hold the move to ask.
      leaveGuard.current?.();
      onSaved();
    } finally {
      setSaving(false);
    }
  };

  // Save anyway makes the refused save over the newer version, so a write
  // that took moves on as Save and next does. One that failed throws, and the
  // dialog says why; words typed since the refusal are still unsaved, and the
  // item stays for them.
  const saveAnywayAndNext = async () => {
    await editing.saveAnyway();
    if (
      [...rows, ...nested].some(({ name }) => form.getFieldState(name).isDirty)
    )
      return;
    leaveGuard.current?.();
    onSaved();
  };

  // A translation kept as it stands is marked reviewed: the field is no
  // longer out of date, and the run moves on as a save makes it. The field
  // stays editable while the request is on its way, so it may no longer be
  // clean once it is answered: words typed since are unsaved, and the item
  // stays for them, as it does after Save anyway.
  const keptAndMoveOn = () => {
    if (
      [...rows, ...nested].some(({ name }) => form.getFieldState(name).isDirty)
    )
      return;
    leaveGuard.current?.();
    onSaved();
  };

  // The page's review, under an out-of-date field: a translation that is
  // still right is marked reviewed from here, with no edit made for it.
  // A text inside a container is reviewed by the path its record is kept by,
  // as the page reviews it, and only where the server lists it.
  const review =
    text === undefined || (place.kind === "inside" && unit === undefined)
      ? undefined
      : (state: { readOnly: boolean; focusField: () => void }) => (
          <FieldSourceReview
            document={item.document}
            field={text}
            {...(unit === undefined || unit.path === path
              ? {}
              : { recordPath: unit.path })}
            target={target}
            languageOf={code => languageOf(site, code)}
            origin={translations?.[target.code]?.fields?.[path]?.origin}
            isSaving={editing.isSaving}
            reload={reload}
            onKept={keptAndMoveOn}
            {...state}
          />
        );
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
  const shownLevel =
    level === undefined || inside === undefined
      ? undefined
      : levelTo(level, inside.path);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!rowReadOnly && !editing.isSaving) void saveAndNext();
  };

  const standing = languageStanding(
    translations,
    target.code,
    schema.hasStatus ? live?.status : undefined
  );
  const reach = saveReachSentence(
    saveReach(schema, standing),
    schema,
    target.label
  );
  const claimNotice = useClaimNotice(
    item.document,
    typeof written.id === "string" ? written.id : ""
  );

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
          <EntryLocaleProvider
            // The value's direction is set on its control, so the field around
            // it keeps the page's own — as on the translation page.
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
                  paired={shown !== undefined}
                  source={shown ?? defaultLocale}
                  sourceLabel={labelOfCode(site, shown ?? defaultLocale)}
                  targetLabel={target.label}
                >
                  {text === undefined ? (
                    // The server listed a text the form no longer holds: its
                    // row was moved or removed since it was read.
                    <p className="text-sm text-muted-foreground">
                      This text isn&rsquo;t in the document as it stands now.
                      Its row may have been moved or removed since the list was
                      read.
                    </p>
                  ) : place.kind === "inside" && shownLevel !== undefined ? (
                    <ItemInside
                      container={place.container}
                      level={shownLevel}
                      drawText={(drawn, gate) =>
                        drawRow(
                          {
                            field: drawn.field,
                            name: drawn.path,
                            label: drawn.label,
                          },
                          { basePath: drawn.basePath, inherited: gate }
                        )
                      }
                    />
                  ) : (
                    drawRow(text)
                  )}
                </TranslationCards>
              </form>
            </FormProvider>
          </EntryLocaleProvider>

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

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              // The field's own verdict as well as the document's: a field the
              // server says may not be changed is drawn read-only, and its value
              // is not sent.
              disabled={rowReadOnly || editing.isSaving || saving}
              onClick={() => void saveAndNext()}
            >
              {editing.isSaving || saving ? "Saving…" : "Save and next"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={editing.isSaving || saving}
              onClick={onSkipped}
            >
              Skip
            </Button>
            {/* The document's translation page in this language, where its
              other texts, its history and its publishing are. */}
            <Link
              href={translationAddress(item.document, { target: target.code })}
              className={cn(buttonVariants({ variant: "link" }), "ml-auto")}
            >
              Open in the editor
            </Link>
            {reach !== undefined ? (
              <p className="text-xs text-muted-foreground">{reach}</p>
            ) : null}
          </div>
          <p role="status" className="mt-2 text-sm text-muted-foreground">
            {unchanged && !editing.isDirty ? (
              outOfDate ? (
                <>
                  Nothing was changed, so nothing was saved. If the translation
                  is still right, open What changed and keep it as it is;
                  otherwise change it, or skip this field.
                </>
              ) : (
                "Nothing was changed, so nothing was saved. Change the translation, or skip this field."
              )
            ) : null}
          </p>

          <VersionConflictDialog
            conflict={editing.conflict}
            keepsRecoveryPoints={false}
            compareHref={null}
            onLoadCurrent={editing.loadCurrent}
            onSaveAnyway={saveAnywayAndNext}
          />
        </div>
        <QueueContext
          note={text === undefined ? undefined : noteOf(text.field)}
          language={target}
        />
      </div>
    </UnsavedChangesGuard>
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
