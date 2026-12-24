"use client";

/**
 * The blocks field's control: a summary of what the field holds, and the way in
 * to the editor that changes it.
 *
 * At rest it draws `PageBuilderCard`: the page itself, small and inert, and one
 * way in. A list of block TYPE NAMES was what stood here, and it read as an
 * inert summary rather than as the door to the editor — the confusion
 * Gutenberg's own design discussion of editor switching warns about.
 *
 * ## Why the editor is a screen of its own
 *
 * A block canvas needs the window. Rendered inline it would compete with the
 * form's own measure, and every published page it previews is wider than the
 * column a field occupies — so an inline canvas previews a layout at a width
 * the site never uses. The editor is the document's own view at its own
 * address instead, which this card links to: the admin keeps the document's
 * form, lock, recovery and leave guard around it, and nothing the editor draws
 * sits inside this form, so nothing it draws can submit it.
 *
 * @module @nextlyhq/plugin-page-builder/admin/BlocksField
 */

import {
  navigateTo,
  useDocumentActions,
  useDocumentIdentity,
  useDocumentLocale,
  useDocumentViewUnsaved,
  useFieldAddress,
  type DocumentActionOutcome,
  type DocumentIdentity,
} from "@nextlyhq/plugin-sdk/admin";
import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import {
  useController,
  type Control,
  type FieldValues,
  type Path,
} from "react-hook-form";

import { acceptedKinds } from "../fields/blocks-options";

import {
  claimOpenAfterSave,
  fieldBuilderAddress,
  openBuilderAfterSave,
  type BuilderAddress,
} from "./editor/mount/builder-address";
import {
  centreWhileSettling,
  claimBuilderReturn,
} from "./editor/mount/builder-return";
import { documentFrom, PLUGIN_SOURCE } from "./editor/mount/stored-document";
import { useFilledDefaultNotice } from "./filled-default-notice";
import {
  PageLayoutPicker,
  usePageLayoutAsk,
  usePageLayoutRegions,
} from "./page-layout";
import {
  PageBuilderCard,
  SAVE_AND_OPEN_LABEL,
  SAVE_DRAFT_AND_OPEN_LABEL,
  type SaveAndOpen,
} from "./PageBuilderCard";
import { PageInDetails } from "./PageInDetails";
import { useFormPublishOffer } from "./publish-offer";
import { useRestingPageRender } from "./use-resting-page-render";

/*
 * Re-exported from where they now live, because this module is where their
 * tests and the package's own imports have always found them.
 */
export { documentFrom } from "./editor/mount/stored-document";
export {
  withoutSelf,
  withoutSelfPatterns,
  type ComponentGraph,
} from "./editor/components/offered-library";

export interface BlocksFieldProps<
  TFieldValues extends FieldValues = FieldValues,
> {
  /** Field path this control reads and writes. */
  name: Path<TFieldValues>;
  /** React Hook Form control the entry form owns. */
  control: Control<TFieldValues>;
  /**
   * The field's own declaration, as the admin passes it to every plugin field
   * editor.
   *
   * Read for the kinds it accepts, and for nothing else. Without it the editor
   * has to guess what an empty document should be, and its only available
   * guess is a page — which is the one answer a pattern or component store
   * refuses.
   *
   * Named `field` because that is the name the admin passes it under
   * (`FieldRenderer` spreads `{ ...commonProps, field }` into every plugin
   * field editor). A prop named for what this file wants to call it would type
   * fine, arrive never, and leave the defect in place looking fixed.
   */
  field?: { blocks?: unknown };
  /**
   * The document is being READ, not edited, so no way in is offered.
   *
   * The admin passes this to every field through one `commonProps`, and a field
   * that ignores it does not merely look wrong: this one opened a full-screen
   * editor bound to whichever form was nearest, which in a version-history view
   * is the SNAPSHOT'S. Committing there writes into a past version of the
   * document — `ReadOnlyDocumentForm` states that as impossible in its own
   * docblock, and nothing was enforcing it.
   */
  readOnly?: boolean;
  /**
   * The field is unavailable — no permission, or a form mid-submit.
   *
   * Accepted alongside `readOnly` because the admin sets the two independently,
   * and a field honouring one of them is a field that is wrong half the time.
   * Both mean the same thing here: there is no way in.
   */
  disabled?: boolean;
}

/**
 * Whether this field may be edited at all.
 *
 * Exported and tested apart from the render for the same reason `documentFrom`
 * is: this package has no DOM harness, and the rule is worth pinning on its own
 * because getting it wrong is not cosmetic. A blocks field that ignored
 * `readOnly` offered a full-screen editor from inside a version-history view,
 * bound to the SNAPSHOT'S form — so committing wrote into a past version of the
 * document.
 *
 * Both flags mean the same thing here. The admin sets them independently —
 * `readOnly` for a document being read, `disabled` for no permission or a form
 * mid-submit — and a field honouring one of them is a field that is wrong half
 * the time.
 */
export function canEditBlocks(options: {
  readOnly?: boolean;
  disabled?: boolean;
}): boolean {
  return options.readOnly !== true && options.disabled !== true;
}

/**
 * The field's card on the form, or one line where the form's body is shown by
 * the builder open on this very field: there the page is a switch away, and
 * its blocks are the canvas's, which the form does not hold yet. Another
 * blocks field of the same document keeps its card there.
 */
export function BlocksField<TFieldValues extends FieldValues = FieldValues>(
  props: BlocksFieldProps<TFieldValues>
): JSX.Element {
  const open = useDocumentViewUnsaved();
  if (open === null || open.path !== props.name) {
    return <BlocksFieldCard {...props} />;
  }
  return (
    <PageInDetails
      value={open.value}
      control={props.control}
      readOnly={props.readOnly === true}
      disabled={props.disabled === true}
    />
  );
}

/** The field at rest on the form: the page itself, small, and the way in. */
function BlocksFieldCard<TFieldValues extends FieldValues = FieldValues>({
  name,
  control,
  readOnly = false,
  disabled = false,
  // Renamed locally because `field` is also what `useController` calls the
  // bound value below, and the two are different things: this is the schema's
  // declaration, that is the form's state.
  field: declaration,
}: BlocksFieldProps<TFieldValues>): JSX.Element {
  const { field } = useController({ name, control });
  const { address, returnedTo, saveAndOpen } = useBuilderWayIn(control, name);

  // What an empty document has to be for THIS field, asked of its declaration
  // as the editor's view asks it, so the card and the editor read one answer.
  const kinds = acceptedKinds(declaration);

  const editable = canEditBlocks({ readOnly, disabled });

  /*
   * The site's own style, read at REST as well as inside the editor.
   *
   * The miniature below is the published renderer, so it needs the sheet that
   * renderer needs. Omitting it is not a neutral choice: `PageRenderer` still
   * emits the DEFAULT token set, so the page draws plausibly while missing this
   * site's named classes and block-type defaults — which is the failure
   * `canvas.tsx` makes the prop required to prevent.
   *
   * The same query the editor makes, so the two share one cache entry rather
   * than fetching twice; `pending` is forwarded so the card can decline to draw
   * a page it cannot draw faithfully yet.
   */
  /*
   * What the resting card draws with, asked as ONE question.
   *
   * The site's style, whether it has arrived, its config and a container name
   * for this field's own box — four reads, each of which produces a
   * faithful-looking wrong page when got subtly wrong. They belong together and
   * not in a control whose job is choosing between two surfaces.
   */
  const restingDocument = useMemo(
    () => documentFrom(field.value, kinds),
    [field.value, kinds]
  );
  const resting = useRestingPageRender(PLUGIN_SOURCE, restingDocument);
  // The header & footer set the page is drawn inside, from the same read and
  // the same unsaved choice the canvas draws its regions from. None for a
  // form that is not a page's.
  const regions = usePageLayoutRegions(control, null).canvas;

  // Asked before a publish from the form, as the editor asks before its own:
  // the components and Layout this document needs that are not live.
  const publishOffer = useFormPublishOffer({
    form: control,
    name,
    value: () => field.value,
    ...usePageLayoutAsk(control),
    subject: restingDocument.kind === "component" ? "component" : "page",
    // The components the card read, for the publish question's reading of
    // the shared styles the page draws with.
    components: () => resting.render.definitions,
  });
  // A component published as the first header or footer: said once.
  useFilledDefaultNotice(restingDocument.kind);

  return (
    <div ref={returnedTo}>
      <PageBuilderCard
        document={restingDocument}
        siteStyles={resting.siteStyles}
        styleState={resting.styleState}
        components={resting.components}
        render={resting.render}
        regions={regions}
        // The gate is passed through rather than restated: `canEditBlocks`
        // answers it, and two readings of "may this author edit" is one more
        // than the question has.
        canEdit={editable}
        onNavigate={navigateTo}
        // The page's Layout, chosen where its blocks are summarised. Draws
        // nothing for a form that is not a page's.
        after={<PageLayoutPicker control={control} disabled={!editable} />}
        {...cardWayIn(address, saveAndOpen)}
      />
      {publishOffer}
    </div>
  );
}

/**
 * Where the builder opens for this field: the document view at the document's
 * own address. The editor is that screen rather than an overlay inside this
 * form, so nothing it draws can submit the form, and it can move between pages
 * without being tied to the one that mounted it.
 *
 * Named by the field's address rather than its form path: inside a repeater's
 * row the form numbers the row by its position, which names another row once
 * the rows are reordered, and the address names it by its saved id. A row not
 * saved yet has no address, and the card says why. Read together with the
 * return from the builder, which is asked by the same address.
 *
 * On an entry never saved, the way in is its first save and then the
 * builder: asked here, and opened by this same field once the entry's form is
 * drawn again at its own address.
 */
function useBuilderWayIn<TFieldValues extends FieldValues>(
  control: Control<TFieldValues>,
  name: Path<TFieldValues>
) {
  const identity = useDocumentIdentity();
  const fieldAddress = useFieldAddress(control, name);
  const address = fieldBuilderAddress(
    identity,
    fieldAddress,
    useDocumentLocale()
  );
  const returnedTo = useBuilderReturn(
    identity,
    "address" in fieldAddress ? fieldAddress.address : undefined
  );
  const saveAndOpen = useSaveAndOpen(identity, address, name);
  useOpenAfterSave(identity, address, name);
  return { address, returnedTo, saveAndOpen };
}

/**
 * The way in on an entry never saved: the form's own Save, run as the bar's
 * control runs it (its validation, its lock, its before-save steps), then the
 * builder once the save has given the entry an id. A refused save leaves the
 * author on the form, which shows why, and asks for nothing.
 *
 * The draft's Save where the collection keeps drafts, so nothing is
 * published; where it keeps none, the first save is the entry itself.
 * Nothing where the form offers no save to this author.
 */
function useSaveAndOpen(
  identity: DocumentIdentity | null,
  address: BuilderAddress,
  field: string
): SaveAndOpen | undefined {
  const actions = useDocumentActions();
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  if (!("unsaved" in address) || identity?.kind !== "collection") {
    return undefined;
  }
  const save = firstSaveOf(actions);
  if (save === undefined) return undefined;
  const collection = identity.slug;
  return {
    label: save.label,
    saving,
    ...(refusal === undefined ? {} : { refusal }),
    run: () => {
      if (saving) return;
      setSaving(true);
      setRefusal(undefined);
      void save
        .run()
        .then(outcome => {
          if (outcome.ok && outcome.item !== undefined) {
            openBuilderAfterSave(collection, outcome.item.id, field);
          }
          setRefusal(unsaidRefusal(outcome));
        })
        .finally(() => setSaving(false));
    },
  };
}

/**
 * Why a save was refused, where nothing else on the screen says it: the
 * form shows its own validation errors, and an outcome marked reported has
 * been said already. A save the author cancelled needs no words.
 */
function unsaidRefusal(outcome: DocumentActionOutcome): string | undefined {
  if (outcome.ok || outcome.reported === true) return undefined;
  if (outcome.reason === "invalid" || outcome.reason === "cancelled") {
    return undefined;
  }
  return outcome.message;
}

/** The first save a new entry's form offers, with what the way in says. */
function firstSaveOf(
  actions: ReturnType<typeof useDocumentActions>
): { label: string; run: () => Promise<DocumentActionOutcome> } | undefined {
  if (actions === null) return undefined;
  if (actions.saveWithoutPublishing !== undefined) {
    return {
      label: SAVE_DRAFT_AND_OPEN_LABEL,
      run: actions.saveWithoutPublishing,
    };
  }
  // A collection without drafts: its one Save makes the entry.
  if (!actions.actions.some(action => action.id === "save")) return undefined;
  return { label: SAVE_AND_OPEN_LABEL, run: () => actions.run("save") };
}

/**
 * Opens the builder where this field was asked to, on an entry never saved,
 * once the entry has been saved and its form drawn at its own address.
 */
function useOpenAfterSave(
  identity: DocumentIdentity | null,
  address: BuilderAddress,
  field: string
): void {
  const href = "href" in address ? address.href : undefined;
  const kind = identity?.kind;
  const slug = identity?.slug;
  const documentId =
    identity?.kind === "collection" ? identity.documentId : undefined;
  useEffect(() => {
    if (href === undefined || kind !== "collection" || slug === undefined) {
      return;
    }
    const saved = { kind, slug, documentId };
    if (claimOpenAfterSave(saved, field)) navigateTo(href);
  }, [href, kind, slug, documentId, field]);
}

/** Why an entry never saved has no way in where its editor offers no save. */
const OPENS_ONCE_SAVED = "Opens in the builder once this entry is saved.";

/**
 * The card's way in from the builder's address: its link, or the save that
 * gives an entry never saved one, and the sentence beneath it — why there is
 * no link, or where the link leads. Kept out of the render so the card is told
 * one thing about its way in, in one place.
 */
function cardWayIn(
  address: BuilderAddress,
  saveAndOpen: SaveAndOpen | undefined
): {
  href: string | undefined;
  saveAndOpen?: SaveAndOpen;
  note?: string;
} {
  if ("unavailable" in address) {
    return { href: undefined, note: address.unavailable };
  }
  if ("unsaved" in address) {
    // An editor offering no save of its own, such as a quick create inside
    // another document's form: the entry opens in the builder once saved.
    if (saveAndOpen === undefined) {
      return { href: undefined, note: OPENS_ONCE_SAVED };
    }
    return saveAndOpen.refusal === undefined
      ? { href: undefined, saveAndOpen }
      : { href: undefined, saveAndOpen, note: saveAndOpen.refusal };
  }
  return address.note === undefined
    ? { href: address.href }
    : { href: address.href, note: address.note };
}

/**
 * Where the author lands on leaving the builder: this field, when it is the
 * one the builder was open on, scrolled into view with its way back in
 * focused. Asked by the field's address, so inside a repeater it is the field
 * in the same row, found by the row's id wherever the row now stands.
 *
 * @returns the ref for the box around the field's card
 */
function useBuilderReturn(
  identity: ReturnType<typeof useDocumentIdentity>,
  address: string | undefined
) {
  const box = useRef<HTMLDivElement>(null);
  // The keeping in view outlives the effect that starts it: the identity is a
  // new object on each render, so the effect runs again on the next one, and
  // a cleanup there would end the keeping while the form is still settling.
  // It ends on its own, at the author's first move, or when the field goes.
  const settling = useRef<(() => void) | null>(null);
  useEffect(() => () => settling.current?.(), []);
  useEffect(() => {
    if (address === undefined || !claimBuilderReturn(identity, address)) {
      return;
    }
    const element = box.current;
    if (element === null) return;
    element
      .querySelector<HTMLElement>("[data-builder-open]")
      ?.focus({ preventScroll: true });
    // Centred, so the row's own header above the card is in view too, and
    // kept centred while the form around it finishes drawing.
    settling.current?.();
    settling.current = centreWhileSettling(element);
  }, [identity, address]);
  return box;
}
