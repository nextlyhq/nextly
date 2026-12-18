/**
 * The SEO tab on an entry's or a Single's edit page, while creating one too.
 *
 * It edits the document's `seo` group through the document's own form, so
 * Save and Publish store what it sets with everything else: as a draft where
 * the type has drafts, live once published. It reads the page's other levels
 * from the plugin's route as the author types, works out the answer with the
 * order the page's head uses, and shows the page's problems as the count
 * beside its label.
 *
 * @module admin/SeoTab
 */
import {
  MediaPickerDialog,
  navigateTo,
  useDocumentField,
  useDocumentViewUnsaved,
  type DocumentTabProps,
} from "@nextlyhq/plugin-sdk/admin";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useFormState, useWatch } from "react-hook-form";

import { receivedHrefFor } from "../received/contract";
import type { SeoTabContext } from "../tab/contract";
import { problemsBadge, seoProblems, type SeoProblem } from "../tab/problems";
import { SEO_GROUP, typedPageLevel } from "../tab/typed";

import type { DISPLAY_FIELDS } from "./display-rows";
import { SeoPanel } from "./SeoPanel";
import { useShareImages } from "./share-images";
import { publishSeoStatus, statusKeyOf } from "./status";
import {
  judgedDocument,
  judgedPastDocument,
  useTabDocument,
  withValueAt,
} from "./tab-document";
import { useSeoTabContext } from "./use-seo-tab-context";
import {
  panelAnswers,
  type PanelAnswers,
  type SeoPanelField,
  type SeoPanelValues,
} from "./values";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Opens the page's own content, where a field the page lacks is filled in. */
function goToContent(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("tab");
  navigateTo(`${url.pathname}${url.search}${url.hash}`);
}

/**
 * The page's problems, shown as the count beside the tab's label, kept while
 * another tab is open; none is shown until the page's levels have been read.
 */
function useProblemsBadge(
  answers: PanelAnswers | undefined,
  levels: SeoTabContext | undefined,
  setBadge: DocumentTabProps["setBadge"]
): SeoProblem[] {
  const problems = useMemo(
    () =>
      answers === undefined
        ? []
        : seoProblems(answers.answer, {
            structuredData: levels?.structuredData,
            shareImage: levels?.shareImage,
          }),
    [answers, levels]
  );
  const badge = useMemo(() => problemsBadge(problems), [problems]);
  useEffect(() => {
    if (answers !== undefined) setBadge(badge);
  }, [answers, badge, setBadge]);
  return problems;
}

/**
 * Tells the side panel's SEO line what the tab found, and takes it back as
 * the tab goes, so the line never shows another page's answer.
 */
function useStatusLine(
  context: DocumentTabProps["context"],
  answers: PanelAnswers | undefined,
  count: number,
  typeLabel: string | undefined,
  values: SeoPanelValues
): void {
  const key = statusKeyOf(context);
  const from = answers?.answer.robots.from;
  // The page sets its own display where its typed level holds any display
  // control: the same reading the page's head and the panel's answer make.
  const display =
    typedPageLevel(values).display === undefined ? "site" : "page";
  useEffect(() => {
    if (from === undefined || typeLabel === undefined) return undefined;
    publishSeoStatus(key, {
      listing: from === "type" ? "type" : from === "page" ? "page" : "listed",
      count,
      typeLabel,
      display,
    });
    return () => publishSeoStatus(key, null);
  }, [key, from, count, typeLabel, display]);
}

/** One of the panel's values, as the document's form holds it. */
type DocumentField = ReturnType<typeof useDocumentField>;

/** Each of the panel's values, writable as the person typing it would. */
function useSeoFields(): Record<SeoPanelField, DocumentField> {
  return { ...usePageFields(), ...useDisplayFields() };
}

/** The values about what the page says and where it lives. */
function usePageFields(): Record<
  Exclude<SeoPanelField, (typeof DISPLAY_FIELDS)[number]>,
  DocumentField
> {
  return {
    metaTitle: useDocumentField(`${SEO_GROUP}.metaTitle`),
    metaDescription: useDocumentField(`${SEO_GROUP}.metaDescription`),
    socialTitle: useDocumentField(`${SEO_GROUP}.socialTitle`),
    socialDescription: useDocumentField(`${SEO_GROUP}.socialDescription`),
    ogImage: useDocumentField(`${SEO_GROUP}.ogImage`),
    canonical: useDocumentField(`${SEO_GROUP}.canonical`),
    canonicalElsewhere: useDocumentField(`${SEO_GROUP}.canonicalElsewhere`),
    noindex: useDocumentField(`${SEO_GROUP}.noindex`),
    structuredDataType: useDocumentField(`${SEO_GROUP}.structuredDataType`),
  };
}

/** The values about how search results may show the page. */
function useDisplayFields(): Record<
  (typeof DISPLAY_FIELDS)[number],
  DocumentField
> {
  return {
    maxImagePreview: useDocumentField(`${SEO_GROUP}.maxImagePreview`),
    maxSnippet: useDocumentField(`${SEO_GROUP}.maxSnippet`),
    nosnippet: useDocumentField(`${SEO_GROUP}.nosnippet`),
    noimageindex: useDocumentField(`${SEO_GROUP}.noimageindex`),
    unavailableAfter: useDocumentField(`${SEO_GROUP}.unavailableAfter`),
    noarchive: useDocumentField(`${SEO_GROUP}.noarchive`),
    nocache: useDocumentField(`${SEO_GROUP}.nocache`),
  };
}

/** The tab's props on the live document, which writes through the form. */
type LiveTabProps = Extract<DocumentTabProps, { control: unknown }>;

/** The tab's props while a past version is on screen, read only. */
type PastVersionTabProps = Extract<DocumentTabProps, { pastVersion: unknown }>;

/** Why each of the panel's values was refused at the last save. */
function useSeoErrors(
  control: LiveTabProps["control"]
): Partial<Record<SeoPanelField, string>> {
  const { errors } = useFormState({ control, name: SEO_GROUP });
  const group: unknown = errors[SEO_GROUP];
  if (!isRecord(group)) return {};
  const refused: Partial<Record<SeoPanelField, string>> = {};
  for (const [name, error] of Object.entries(group)) {
    if (isRecord(error) && typeof error.message === "string") {
      refused[name as SeoPanelField] = error.message;
    }
  }
  return refused;
}

/**
 * Where the page's check of what search engines received is: a saved page
 * with an address of its own can be checked, at the address its language
 * serves it at; one being created has nothing served yet.
 */
export function receivedHrefOf(
  id: string | null,
  levels: SeoTabContext | undefined
): string | undefined {
  const served = levels?.served;
  if (id === null || served === undefined || levels === undefined) {
    return undefined;
  }
  return receivedHrefFor(new URL(served, levels.site.origin).href);
}

/** The media library, opened to choose the page's share image. */
function ShareImagePicker({
  open,
  imageId,
  onOpenChange,
  onChoose,
}: {
  open: boolean;
  imageId: string | undefined;
  onOpenChange: (open: boolean) => void;
  onChoose: (id: string) => void;
}): ReactNode {
  return (
    <MediaPickerDialog
      mode="single"
      accept="image/*"
      open={open}
      onOpenChange={onOpenChange}
      {...(imageId === undefined
        ? {}
        : { initialSelectedIds: new Set([imageId]) })}
      onSelect={chosen => {
        const first = chosen[0];
        if (first !== undefined) onChoose(first.id);
        onOpenChange(false);
      }}
    />
  );
}

/** Where the tab is drawn other than on an edit page, what it is told. */
export interface SeoTabElsewhere {
  /**
   * A value the form does not hold yet, at its form path: a design an
   * editor keeps until it stores it, which the page's values come from.
   */
  unsaved?: { path: string; value: unknown };
  /** Shows the page's own fields, where a missing one is filled in. */
  onGoToContent?: () => void;
}

/** What opens the page's own fields: the edit page's content, by default. */
function contentOpener(elsewhere: SeoTabElsewhere): () => void {
  return elsewhere.onGoToContent ?? goToContent;
}

/**
 * The whole document as typed: any of its fields can feed an automatic value
 * (a title, an excerpt, a pattern's field, its address). Over the saved
 * entry, for the dates the form does not hold, and with a value the form
 * does not hold yet put at its path.
 */
export function useTypedDocument(
  control: LiveTabProps["control"],
  unsaved: SeoTabElsewhere["unsaved"],
  // The saved entry, where the caller has one: a result panel that draws
  // only the title and description reads none of its dates.
  entry?: DocumentTabProps["entry"]
): Record<string, unknown> {
  const typed = useWatch({ control }) as Record<string, unknown>;
  const path = unsaved?.path;
  const value = unsaved?.value;
  return useMemo(() => {
    const document = judgedDocument(typed, entry);
    return path === undefined ? document : withValueAt(document, path, value);
  }, [typed, entry, path, value]);
}

/**
 * The value the form does not hold yet that the tab reads in its place: what
 * the tab is told where it is drawn elsewhere, else, drawn in the page
 * editor's Details, the blocks as the canvas holds them. Either is what the
 * preview and the automatic values are worked out from.
 */
export function useUnsavedOf(
  elsewhere: SeoTabElsewhere
): SeoTabElsewhere["unsaved"] {
  const viewUnsaved = useDocumentViewUnsaved();
  return elsewhere.unsaved ?? viewUnsaved ?? undefined;
}

/**
 * The SEO tab: the live document's, which edits it, or, while a past version
 * is on screen, that version's, which only reads it.
 */
export function SeoTab(props: DocumentTabProps & SeoTabElsewhere): ReactNode {
  return "pastVersion" in props ? (
    <PastVersionSeoTab {...props} />
  ) : (
    <LiveSeoTab {...props} />
  );
}

/**
 * The tab on a past version: the page's SEO as that version held it, read
 * only. It sets no count beside its label (the page counts what the version
 * changed there) and does not tell the side panel's SEO line, which speaks
 * for the live document beside it.
 */
function PastVersionSeoTab({
  context,
  entry,
  pastVersion,
  ...elsewhere
}: PastVersionTabProps & SeoTabElsewhere): ReactNode {
  const document = useMemo(
    () => judgedPastDocument(pastVersion.values, entry),
    [pastVersion.values, entry]
  );
  const { target, documentKey } = useTabDocument(context, entry);
  // Scoped to the version: another version's levels are let go as it opens.
  const { context: readLevels, status } = useSeoTabContext(
    target,
    document,
    pastVersion.values
  );
  // Until the version itself is read, its values are empty, and levels read
  // for them say nothing about what it held: nothing judged from them (the
  // previews, where each value comes from, the problems) is shown, even
  // where the levels answered first.
  const versionRead = !pastVersion.loading && !pastVersion.failed;
  const levels = versionRead ? readLevels : undefined;
  const values: SeoPanelValues = useMemo(() => {
    const seo = document[SEO_GROUP];
    return isRecord(seo) ? seo : {};
  }, [document]);
  // No way to set the share image: nothing is written to a past version.
  const images = useShareImages(
    document,
    values,
    levels,
    documentKey,
    undefined
  );
  const answers = useMemo(
    () => panelAnswers(levels, values, images.chosenImage),
    [levels, values, images.chosenImage]
  );
  const problems = useMemo(
    () =>
      answers === undefined
        ? []
        : seoProblems(answers.answer, {
            structuredData: levels?.structuredData,
            shareImage: levels?.shareImage,
          }),
    [answers, levels]
  );

  if (target === null) return null;
  return (
    <SeoPanel
      context={levels}
      // While the version is still being read its values are empty, which
      // says nothing about what it held: the panel waits, as it waits for
      // the page's levels.
      // A version whose read failed holds nothing the panel can show: it
      // says so, as it does when the page's levels cannot be read, rather
      // than showing empty values as the version's SEO.
      status={
        pastVersion.failed ? "failed" : pastVersion.loading ? "loading" : status
      }
      answers={answers}
      problems={problems}
      values={values}
      chosenImage={versionRead ? images.chosenImage : undefined}
      writable={false}
      onSet={() => {}}
      documentKey={documentKey}
      shownImageFile={versionRead ? images.contentImage : undefined}
      onGoToField={contentOpener(elsewhere)}
      receivedHref={receivedHrefOf(target.id, levels)}
    />
  );
}

/** The tab on the live document, which edits its SEO through the form. */
function LiveSeoTab({
  context,
  control,
  documentLock,
  entry,
  setBadge,
  ...elsewhere
}: LiveTabProps & SeoTabElsewhere): ReactNode {
  const document = useTypedDocument(control, useUnsavedOf(elsewhere), entry);
  const fields = useSeoFields();
  const errors = useSeoErrors(control);
  const { target, documentKey } = useTabDocument(context, entry);
  const { context: levels, status } = useSeoTabContext(target, document);
  const [choosing, setChoosing] = useState(false);

  const values: SeoPanelValues = useMemo(() => {
    const seo = document[SEO_GROUP];
    return isRecord(seo) ? seo : {};
  }, [document]);
  const images = useShareImages(
    document,
    values,
    levels,
    documentKey,
    fields.ogImage?.set
  );
  const { imageId, chosenImage } = images;
  const answers = useMemo(
    () => panelAnswers(levels, values, chosenImage),
    [levels, values, chosenImage]
  );
  const problems = useProblemsBadge(answers, levels, setBadge);
  useStatusLine(context, answers, problems.length, levels?.typeLabel, values);

  if (target === null) return null;
  // Read-only while the document is held, and for someone who may not
  // change this page's SEO, whose save would keep the stored SEO.
  const writable =
    !documentLock.readOnly &&
    fields.metaTitle?.writable !== false &&
    levels?.mayChange !== false;
  return (
    <>
      <SeoPanel
        context={levels}
        status={status}
        answers={answers}
        problems={problems}
        values={values}
        chosenImage={chosenImage}
        writable={writable}
        errors={errors}
        onSet={(field, next) => {
          fields[field]?.set(next);
        }}
        documentKey={documentKey}
        onChooseImage={() => setChoosing(true)}
        shownImageFile={images.contentImage}
        onMakeShareImage={images.make}
        onGoToField={contentOpener(elsewhere)}
        receivedHref={receivedHrefOf(target.id, levels)}
      />
      <ShareImagePicker
        open={choosing}
        imageId={imageId}
        onOpenChange={setChoosing}
        onChoose={id => fields.ogImage?.set(id)}
      />
    </>
  );
}
