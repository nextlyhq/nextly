"use client";

/**
 * The Design card of an entry's side panel: which of its collection's
 * templates the entry is shown with on the site, picked here where the
 * collection has more than one, a Preview of it beside the form, and, for an
 * entry that has a design of its own from before, the ways to edit it, make
 * it a template or take it away. Nothing offers an entry a new design of its
 * own: an entry that should look different picks another template.
 *
 * Declared as a side panel section at the `collection.edit` place, after
 * Status and Publishing, and above the form on a phone (`narrow: "above-form"`), where the
 * panel opens only from the document's menu. It is offered on every
 * collection's entries, including a
 * collection the Schema Builder adds later, which no list of slugs could
 * name. It applies to an entry whose collection has pages
 * (`collectionHasPages`: an address in code, the page builder's or the
 * site's own, or a template already) and may have a template, and draws
 * nothing for any other, which leaves no section behind. A collection with
 * no public address and no template, a data-only one such as Categories,
 * Tags or a form's submissions, gets no card, so nothing here suggests a
 * template for it.
 *
 * What it shows, from the one read every own-design surface shares:
 *
 * - **Uses the template**: "Shown with: <template>", then "Edit template",
 *   which opens the template in the builder, "· Preview · View page" ("View
 *   page" where the entry has a page of its own). Where the collection has
 *   alternates and the author may update the entry, the template's name is a
 *   picker listing the default first ("Jobs (default)") and then the
 *   alternates by name; a pick is saved at once, and the site draws the
 *   entry with it while it is published, else with the default.
 * - **No address**: the template is published, but the page builder serves
 *   the collection nowhere (no address in code nor on the template) and the
 *   site declares no page of its own, so no entry is a page yet. The card
 *   says so under its line, with "Set the address", which
 *   opens the template's form, to someone who may manage template routing,
 *   and who can set it to anyone else. An own design says the same.
 * - **Own design, not published**: visitors still see the template, said
 *   plainly; Edit design, Preview, and Remove own design… behind a
 *   confirmation. The confirmation runs the removal as a dry run as it opens,
 *   so a removal the site would refuse is said before it is offered; the
 *   confirmed removal is judged again by the server.
 * - **Own design, published**: visitors see it; the same actions.
 *   Either own design state offers "Make it a template" to someone who may
 *   make templates: the design becomes a named alternate of the collection,
 *   which the entry then picks, so the site draws it as before.
 * - **No template yet**: "Design: none yet", what a collection template is,
 *   in one line and a small picture ending at the collection's address, and
 *   "Design how each post looks" where the author may create one, which
 *   opens the dialog the first template is made from
 *   (`TemplateCreateDialog`), previewing this entry once made.
 * - **Template not published yet**: the same "Shown with: <template>" and
 *   "Edit template", with a Draft pill, and that the collection's entries
 *   follow it once it is published. The entry is not a page on the site
 *   yet, so there is nothing to preview.
 * - **Shown by the site's own page**: no published template, but the site
 *   declares where the collection's entries are shown and the page builder
 *   has no address for them, so the site's own route shows the entry. The
 *   card says so, with the entry's address linked, and still offers the
 *   template, which is the way to design the entries here instead.
 *
 * Both template states draw their line with {@link ShownWithLine}, the one
 * place the template is named, picked and opened from while it draws, or
 * will draw, the entry. Where the site's own page shows the entry instead, the card
 * keeps "Open the … template", since saying the entry is shown with the
 * template would be untrue there.
 *
 * Preview is the editor's own: beside the form where the editor offers that,
 * which folds this panel as the document bar's Preview does, and otherwise in
 * a new tab, as the bar's press does there. It is not offered where the
 * editor offers no preview (`useDocumentPreview` answers `null`).
 *
 * Whether the entry has its own design is asked of the entry's own lookup
 * (`?entry=`), answered by its key, never read off the collection's list,
 * which is capped. Nothing is drawn until it has answered once: the section applies to
 * some collections and not others, and a placeholder would put a heading on
 * every entry of the ones it does not. The read is cached by collection, so
 * the next entry opens with it in hand.
 *
 * @module admin/EntryDesignSection
 */
import {
  useCurrentUserId,
  useDocumentPreview,
  useDocumentStatus,
  usePluginRoute,
  type DocumentPanelSectionProps,
} from "@nextlyhq/plugin-sdk/admin";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from "@nextlyhq/ui";
import {
  Brush,
  Eye,
  LayoutTemplate,
  MapPin,
  Plus,
  Shapes,
  TriangleAlert,
} from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from "react";

import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import {
  TEMPLATE_ROUTING_ROUTE_PATH,
  type TemplateAction,
  type TemplateRoutingAccess,
} from "../templates/template-actions-contract";

import { DESTRUCTIVE_CONFIRM_CLASS } from "./destructive-confirm";
import {
  DryRunVerdictWords,
  useDryRunVerdict,
  type DryRunVerdict,
  type DryRunWords,
} from "./dry-run-verdict";
import {
  rememberEntry,
  templatePreviewStore,
} from "./editor/templates/template-preview-memory";
import {
  builderHref,
  currentEntryPage,
  designOf,
  entryHref,
  OWN_DESIGN_WORDS as WORDS,
  openInAdmin,
  pickableTemplates,
  pickedTemplateOf,
  reasonOf,
  runTemplateAction,
  useEntryDesign,
  type EntryDesignItem,
  type EntryDesignsResponse,
  type PickableTemplate,
} from "./entry-designs-client";
import { OwnDesignPill } from "./OwnDesignPill";
import { routingAnswerOf } from "./TemplateAddressField";
import { TemplateCreateDialog } from "./TemplateCreateDialog";
import { TemplateIntro } from "./TemplateIntro";

/** Which of its states the section is in. */
export type EntryDesignState =
  | { readonly kind: "uses-template" }
  | { readonly kind: "no-address" }
  | { readonly kind: "own"; readonly design: EntryDesignItem }
  | { readonly kind: "no-published-template" }
  | { readonly kind: "served-by-site"; readonly address: string | null }
  | { readonly kind: "not-drawn" };

/**
 * The section's state for `entryId` from the entry's own lookup, never the
 * collection's capped list. Where the templates were withheld from the
 * reader, it says nothing: "no template" would be a claim about what is
 * stored. An own design stands whatever the template's state; without one,
 * a published template draws the entry where the page builder has an
 * address for the collection, a draft one or none leaves it off the site
 * unless the site's own route shows it, and a collection that has no pages
 * or may not have a template gets no section. A published template with no
 * address draws no entry: the site's own route shows them where it declares
 * one, and nothing does otherwise.
 */
export function entryDesignStateOf(
  answer: EntryDesignsResponse,
  entryId: string
): EntryDesignState {
  if (!answer.meta.templateReadable) return { kind: "not-drawn" };
  const design = designOf(answer, entryId);
  if (design !== undefined) return { kind: "own", design };
  // Only where the collection has pages does the card mean anything.
  if (!answer.meta.hasPages) return { kind: "not-drawn" };
  const { template, templateAllowed, address } = answer.meta;
  const site = answer.meta.servedBySite;
  if (template?.status === "published") {
    if (address !== null) return { kind: "uses-template" };
    return site === null
      ? { kind: "no-address" }
      : { kind: "served-by-site", address: site.address };
  }
  if (template !== null || templateAllowed) {
    return site === null
      ? { kind: "no-published-template" }
      : { kind: "served-by-site", address: site.address };
  }
  return { kind: "not-drawn" };
}

/**
 * Whether no entry of the collection is a page: the page builder has no
 * address for it and the site declares no page of its own.
 */
function shownNowhere(answer: EntryDesignsResponse): boolean {
  return answer.meta.address === null && answer.meta.servedBySite === null;
}

/** The template visitors see, by its own title, while it is published. */
function liveTemplate(answer: EntryDesignsResponse): string | null {
  const { template } = answer.meta;
  return template?.status === "published" ? template.title : null;
}

/** The side panel section, as the admin draws it for every entry. */
export function EntryDesignSection({
  collectionSlug,
  entryId,
  documentLock,
}: DocumentPanelSectionProps): JSX.Element | null {
  const read = useEntryDesign(collectionSlug, entryId);
  useRefreshOnStatus(read.refetch);
  if (read.error !== null && read.data === undefined) {
    return (
      <div role="alert" className="space-y-2 text-sm">
        <p className="text-muted-foreground">{WORDS.loadFailed}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={read.refetch}
        >
          {WORDS.retry}
        </Button>
      </div>
    );
  }
  if (read.data === undefined) return null;
  const answer = read.data;
  const state = entryDesignStateOf(answer, entryId);
  if (state.kind === "not-drawn") return null;
  // A colleague's claim, a past version on screen or a removed collection
  // holds this section's writes as it holds the editor's own Delete.
  const held = documentLock.actionsDisabled;
  const refresh = read.refetch;
  switch (state.kind) {
    case "uses-template":
    case "no-address":
      return (
        <UsesTemplate
          answer={answer}
          collection={collectionSlug}
          entryId={entryId}
          held={held}
          onChanged={refresh}
          noAddress={state.kind === "no-address"}
        />
      );
    case "own":
      return (
        <OwnDesign
          answer={answer}
          collection={collectionSlug}
          entryId={entryId}
          design={state.design}
          held={held}
          onChanged={refresh}
        />
      );
    case "no-published-template":
      return (
        <NoPublishedTemplate
          answer={answer}
          collection={collectionSlug}
          entryId={entryId}
          held={held}
          onChanged={refresh}
        />
      );
    case "served-by-site":
      return (
        <ServedBySite
          answer={answer}
          address={state.address}
          collection={collectionSlug}
          entryId={entryId}
          held={held}
        />
      );
  }
}

/**
 * Reads the card again when the document's saved state changes (published,
 * unpublished, a draft kept or let go): where the entry's page is can change
 * with it, and "View page" must not keep an address the site no longer
 * serves. Not on the first drawing, which has just read.
 */
function useRefreshOnStatus(refetch: () => void): void {
  const status = useDocumentStatus();
  const stateKey =
    status === null
      ? null
      : `${status.status}|${String(status.hasWorkingDraft)}`;
  const seen = useRef(stateKey);
  const latest = useRef(refetch);
  latest.current = refetch;
  useEffect(() => {
    if (seen.current === stateKey) return;
    seen.current = stateKey;
    latest.current();
  }, [stateKey]);
}

/** The section's card: one frame for every state, an own design's outlined. */
function DesignCard({
  own = false,
  children,
}: {
  own?: boolean;
  children: ReactNode;
}): JSX.Element {
  return (
    <div
      className={[
        "flex flex-col gap-2.5 rounded-lg border bg-card p-3 text-card-foreground",
        own ? "border-primary/40" : "border-border",
      ].join(" ")}
    >
      {children}
    </div>
  );
}

/** The card's heading: the design that draws the entry, by its name. */
function CardHeading({ children }: { children: string }): JSX.Element {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <LayoutTemplate className="h-4 w-4" aria-hidden="true" />
      </span>
      <h4 className="min-w-0 truncate text-sm font-semibold" title={children}>
        {children}
      </h4>
    </div>
  );
}

/**
 * What the card's Preview runs: the editor's own preview, beside the form
 * where it offers that, else in a new tab; `null` where the editor offers no
 * preview, and the card then offers none.
 */
function usePreviewOpener(): (() => void) | null {
  const preview = useDocumentPreview();
  if (preview === null) return null;
  return () => {
    if (preview.openBeside !== undefined) preview.openBeside();
    else void preview.open();
  };
}

/** The card's Preview button, pressing `show`. */
function PreviewButton({ show }: { show: () => void }): JSX.Element {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="flex-1"
      onClick={show}
    >
      <Eye className="h-4 w-4" aria-hidden="true" />
      {WORDS.preview}
    </Button>
  );
}

/** The reason a held action gives, on its control. */
const HELD_REASON = "This document's changes are on hold.";

/**
 * What the card says while the collection has no address: no entry is a
 * page yet, and "Set the address" to someone who may manage template
 * routing, or who can to anyone else. Asked of the routing read only here,
 * so a collection with an address asks nothing more.
 */
function NoAddressSays({
  answer,
}: {
  answer: EntryDesignsResponse;
}): JSX.Element {
  const { meta } = answer;
  const template = meta.template;
  const routing = routingAnswerOf(
    usePluginRoute<TemplateRoutingAccess>({
      plugin: PAGE_BUILDER_PLUGIN_NAME,
      path: TEMPLATE_ROUTING_ROUTE_PATH,
      // Fresh on every mount, as the Address field asks it.
      staleTime: 0,
    })
  );
  let action: ReactNode = null;
  // The address is set on the collection's template: with none, there is
  // nothing to set it on.
  if (template !== null && routing.state === "answered") {
    action = routing.mayManageRouting ? (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={OFFER_BUTTON_CLASS}
        // The template's own form, where its Address is set.
        onClick={() =>
          openInAdmin(entryHref(meta.templatesCollection, template.id))
        }
      >
        <MapPin className="h-4 w-4" aria-hidden="true" />
        {WORDS.setAddress}
      </Button>
    ) : (
      <p className="text-xs text-muted-foreground">{WORDS.whoSetsAddress}</p>
    );
  } else if (template !== null && routing.state === "failed") {
    // Whether this author may set it is unknown; who can set it is not.
    action = (
      <p className="text-xs text-muted-foreground">{WORDS.whoSetsAddress}</p>
    );
  }
  return (
    <>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {WORDS.noAddress(meta.names.plural)}
      </p>
      {action}
    </>
  );
}

/**
 * "View page" pressed, its tab already open: sent to the entry's page as the
 * site answers it now, so a slug saved since the card was read is followed.
 * Where the entry has no page now, the tab closes and the card says so;
 * where the site could not be asked, it closes and says only that.
 */
function followEntryPage(
  tab: Window,
  collection: string,
  entryId: string,
  singular: string
): void {
  // The page must not reach back into the admin, as `rel="noreferrer"` says.
  tab.opener = null;
  const fail = (message: string): void => {
    tab.close();
    toast.error(message);
  };
  currentEntryPage(collection, entryId).then(
    page => {
      if (page === null) return fail(WORDS.pageGone(singular));
      tab.location.href = page;
    },
    // A failed read (offline, a server error) says nothing about the page.
    () => fail(WORDS.pageUnchecked(singular))
  );
}

/**
 * What names the template the entry is shown with and opens it: "Shown with:
 * <template>" as the card's heading, a Draft pill after the name while it is
 * not published and `trailing` at its end, then a row that starts with "Edit
 * template" and goes on with `children` (Preview and View page, where the
 * card offers them). The template is the one the entry picked, else the
 * collection's default. Where the collection has alternates and the author
 * may update the entry, the name is the picker ({@link TemplatePicker});
 * otherwise it is plain text. The name wraps rather than being cut: the side
 * panel is narrow, and the name is what the line is for.
 */
function ShownWithLine({
  answer,
  collection,
  entryId,
  held,
  onChanged,
  trailing = null,
  children = null,
}: {
  answer: EntryDesignsResponse;
  collection: string;
  entryId: string;
  held: boolean;
  onChanged: () => void;
  trailing?: ReactNode;
  children?: ReactNode;
}): JSX.Element | null {
  const openTemplate = useTemplateOpener(answer, entryId);
  const template = pickedTemplateOf(answer, entryId);
  if (template === null) return null;
  const listed = pickableTemplates(answer);
  const fallback = listed[0];
  const picker = answer.meta.mayPick && listed.length > 1;
  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5 text-sm">
        <h4 className="min-w-0 break-words leading-snug">
          <span className="text-muted-foreground">{WORDS.shownWith}</span>{" "}
          {picker ? null : (
            <span className="font-semibold">{template.title}</span>
          )}
        </h4>
        {picker ? (
          <TemplatePicker
            templates={listed}
            picked={template}
            collection={collection}
            entryId={entryId}
            held={held}
            onChanged={onChanged}
          />
        ) : null}
        {template.status === "published" ? null : (
          <span className="shrink-0 rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
            {WORDS.draft}
          </span>
        )}
        {trailing}
      </div>
      <div className="flex min-w-0 items-center gap-1.5 text-sm">
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto shrink-0 px-0"
          onClick={() => openTemplate(template.id)}
        >
          {WORDS.editTemplate}
        </Button>
        {children}
      </div>
      {!template.isDefault &&
      template.status !== "published" &&
      fallback?.status === "published" ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {WORDS.pickedUnpublished(template.title, fallback.title)}
        </p>
      ) : null}
    </>
  );
}

/** The picker's value for the default, which is picked as no alternate. */
const DEFAULT_PICK = "__default";

/**
 * The picker of the entry's template, in place of its name: the default
 * first, named "(default)", then the alternates by name. A pick is saved at
 * once, as the server's own pick action, and the card reads again; a
 * refusal is said and the picker keeps what is stored. Held, like every
 * other write of the card, while the document's changes are.
 */
function TemplatePicker({
  templates,
  picked,
  collection,
  entryId,
  held,
  onChanged,
}: {
  templates: readonly PickableTemplate[];
  picked: PickableTemplate;
  collection: string;
  entryId: string;
  held: boolean;
  onChanged: () => void;
}): JSX.Element {
  const [saving, setSaving] = useState<string | null>(null);
  const valueOf = (template: PickableTemplate): string =>
    template.isDefault ? DEFAULT_PICK : template.id;
  const pick = (value: string): void => {
    const chosen = templates.find(template => valueOf(template) === value);
    if (chosen === undefined || value === valueOf(picked)) return;
    setSaving(value);
    runTemplateAction({
      kind: "pick-entry-template",
      collection,
      entry: entryId,
      template: chosen.isDefault ? null : chosen.id,
    })
      .then(
        () => {
          toast.success(WORDS.pickedToast(chosen.title));
          onChanged();
        },
        (error: unknown) => toast.error(reasonOf(error, WORDS.pickFailed))
      )
      .finally(() => setSaving(null));
  };
  return (
    <Select
      value={saving ?? valueOf(picked)}
      onValueChange={pick}
      disabled={held || saving !== null}
    >
      <SelectTrigger
        aria-label={WORDS.pickLabel}
        {...(held ? { title: HELD_REASON } : {})}
        className="h-7 w-auto min-w-0 max-w-full gap-1 px-2 text-sm font-semibold"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {templates.map(template => (
          <SelectItem key={template.id} value={valueOf(template)}>
            {template.isDefault
              ? WORDS.defaultOption(template.title)
              : template.title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * "· Preview · View page" after Edit template: the editor's own preview
 * where it offers one, and the entry's own page on the site where it has
 * one, each after its separator, so nothing is left dangling where either
 * is missing.
 */
function PreviewAndPage({
  collection,
  entryId,
  page,
  singular,
}: {
  collection: string;
  entryId: string;
  /** The entry's own page on the site, or null where it has none. */
  page: string | null;
  singular: string;
}): JSX.Element {
  const showPreview = usePreviewOpener();
  const dot = (
    <span aria-hidden="true" className="text-muted-foreground">
      ·
    </span>
  );
  return (
    <>
      {showPreview === null ? null : (
        <>
          {dot}
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto shrink-0 px-0"
            onClick={showPreview}
          >
            {WORDS.preview}
          </Button>
        </>
      )}
      {page === null ? null : (
        <>
          {dot}
          <a
            href={page}
            target="_blank"
            rel="noreferrer"
            onClick={event => {
              // A tab opened now, while the press is the browser's to allow;
              // where it is refused, the link opens its own address instead.
              const tab = window.open("", "_blank");
              if (tab === null) return;
              event.preventDefault();
              followEntryPage(tab, collection, entryId, singular);
            }}
            className="shrink-0 rounded-sm font-medium text-foreground underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {WORDS.viewPage}
          </a>
        </>
      )}
    </>
  );
}

/**
 * The card while the entry follows one of its collection's templates: the
 * {@link ShownWithLine}, its row going on with "Preview · View page" ("View
 * page" only where the entry has a page of its own). Without an address it
 * says under them that no entry is a page yet.
 */
function UsesTemplate({
  answer,
  collection,
  entryId,
  held,
  onChanged,
  noAddress,
}: {
  answer: EntryDesignsResponse;
  collection: string;
  entryId: string;
  held: boolean;
  onChanged: () => void;
  /** The collection has no address, so no entry is a page yet. */
  noAddress: boolean;
}): JSX.Element {
  const { meta } = answer;
  return (
    <DesignCard>
      <ShownWithLine
        answer={answer}
        collection={collection}
        entryId={entryId}
        held={held}
        onChanged={onChanged}
      >
        <PreviewAndPage
          collection={collection}
          entryId={entryId}
          page={noAddress ? null : meta.entryPage}
          singular={meta.names.singular}
        />
      </ShownWithLine>
      {noAddress ? <NoAddressSays answer={answer} /> : null}
    </DesignCard>
  );
}

/**
 * Open the collection's template in the builder, previewing the entry the
 * card is on: remembered as the template's preview, as a choice in its
 * Previewing picker is, so the builder opens on this entry.
 */
function useTemplateOpener(
  answer: EntryDesignsResponse,
  entryId: string
): (templateId: string) => void {
  const userId = useCurrentUserId();
  const { templatesCollection } = answer.meta;
  return templateId => {
    rememberEntry(templatePreviewStore(userId), templateId, entryId);
    openInAdmin(builderHref(templatesCollection, templateId));
  };
}

/**
 * What an own design means for visitors: they see it once published, and
 * the template, said as a warning, until then.
 */
function OwnDesignSays({
  published,
  singular,
  template,
}: {
  published: boolean;
  singular: string;
  template: string | null;
}): JSX.Element {
  if (published) {
    return (
      <p className="text-xs leading-relaxed text-muted-foreground">
        {WORDS.publishedSays(singular, template)}
      </p>
    );
  }
  return (
    <Alert variant="warning" className="p-2.5">
      <AlertDescription className="flex items-start gap-2 text-xs leading-relaxed">
        <TriangleAlert
          className="mt-0.5 h-3.5 w-3.5 shrink-0"
          aria-hidden="true"
        />
        <span>{WORDS.unpublishedWarning(template)}</span>
      </AlertDescription>
    </Alert>
  );
}

/**
 * The template visitors see where an entry has no published design of its
 * own: the live one, or none while no entry is a page at all.
 */
function seenTemplate(answer: EntryDesignsResponse): string | null {
  return shownNowhere(answer) ? null : liveTemplate(answer);
}

/**
 * What an own design's card says of it: a published one is ready, and said
 * to be shown nowhere while no entry is a page; otherwise what visitors see,
 * a draft still told to publish first.
 */
function OwnDesignNote({
  answer,
  published,
}: {
  answer: EntryDesignsResponse;
  published: boolean;
}): JSX.Element {
  if (published && shownNowhere(answer)) {
    return <NoAddressSays answer={answer} />;
  }
  return (
    <OwnDesignSays
      published={published}
      singular={answer.meta.names.singular}
      template={seenTemplate(answer)}
    />
  );
}

function OwnDesign({
  answer,
  collection,
  entryId,
  design,
  held,
  onChanged,
}: {
  answer: EntryDesignsResponse;
  collection: string;
  entryId: string;
  design: EntryDesignItem;
  held: boolean;
  onChanged: () => void;
}): JSX.Element {
  const showPreview = usePreviewOpener();
  const { meta } = answer;
  const template = liveTemplate(answer);
  const seen = seenTemplate(answer);
  const published = design.status === "published";
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // A new value each time the confirmation opens, so each opening asks the
  // site afresh, and none while it is closed, so nothing is asked unseen.
  const removal = useMemo<TemplateAction | null>(
    () =>
      confirming
        ? { kind: "remove-entry-design", collection, entry: entryId }
        : null,
    [confirming, collection, entryId]
  );
  const verdict = useDryRunVerdict(removal, attempt, WORDS.removeJudgeFailed);

  const openConfirm = (): void => {
    setRefusal(null);
    setConfirming(true);
  };

  const remove = (): void => {
    if (removal === null) return;
    setRemoving(true);
    setRefusal(null);
    runTemplateAction(removal)
      .then(
        () => {
          toast.success(WORDS.removedToast(template));
          setConfirming(false);
          onChanged();
        },
        // The server judges the removal again: a refusal that appeared
        // after the dry run is said in the dialog, which stays open.
        (error: unknown) => setRefusal(reasonOf(error, WORDS.removeFailed))
      )
      .finally(() => setRemoving(false));
  };

  return (
    <DesignCard own>
      <div className="flex min-w-0 items-center">
        <OwnDesignPill published={published} template={seen} />
      </div>
      <OwnDesignNote answer={answer} published={published} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          className="flex-1"
          onClick={() =>
            openInAdmin(builderHref(meta.templatesCollection, design.id))
          }
        >
          <Brush className="h-4 w-4" aria-hidden="true" />
          {WORDS.edit}
        </Button>
        {showPreview === null ? null : <PreviewButton show={showPreview} />}
      </div>
      {/* The admin's destructive text pairing: the base red is lighter
        than the 4.5:1 text minimum on a light card, so light mode reads its
        darker shade and dark mode the base, which passes there. */}
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto self-start px-0 text-xs text-destructive-700 dark:text-destructive"
        disabled={held}
        {...(held ? { title: HELD_REASON } : {})}
        onClick={openConfirm}
      >
        {WORDS.remove}
      </Button>
      <p className="text-xs text-muted-foreground">
        {WORDS.goesWithEntry(meta.names.singular)}
      </p>
      <MakeItATemplate
        answer={answer}
        collection={collection}
        entryId={entryId}
        design={design}
        held={held}
        onChanged={onChanged}
      />
      <AlertDialog
        open={confirming}
        onOpenChange={next => {
          if (!removing) setConfirming(next);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {WORDS.removeTitle(meta.names.singular)}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {WORDS.removeSays(design.title, template, meta.names.plural)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <CheckedNotes
            verdict={verdict}
            words={{
              judging: WORDS.removeJudging,
              refused: WORDS.removeRefused,
            }}
            onRetry={() => setAttempt(attempt + 1)}
            refusal={refusal}
          />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removing}>
              {WORDS.keep}
            </AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              // The page builder's confirming red, as its other dialogs take.
              className={DESTRUCTIVE_CONFIRM_CLASS}
              // Offered only once the dry run says the site would accept it,
              // and never while the document's changes are held.
              disabled={removing || held || verdict.kind !== "allowed"}
              onClick={remove}
            >
              {removing ? WORDS.removing : WORDS.removeConfirm}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </DesignCard>
  );
}

function NoPublishedTemplate({
  answer,
  collection,
  entryId,
  held,
  onChanged,
}: {
  answer: EntryDesignsResponse;
  collection: string;
  entryId: string;
  held: boolean;
  onChanged: () => void;
}): JSX.Element {
  const { meta } = answer;
  // With no template at all, the card explains what one is; a draft one
  // says it isn't published yet and is offered to open.
  if (meta.template === null) {
    return (
      <DesignCard>
        <CardHeading>{WORDS.noDesignHeading}</CardHeading>
        <TemplateIntro
          singular={meta.names.singular}
          address={meta.address}
          place="card"
        />
        <TemplateOffer
          answer={answer}
          collection={collection}
          entryId={entryId}
          held={held}
          primary
        />
      </DesignCard>
    );
  }

  // A draft template: the same line, marked Draft, with what publishing it
  // does.
  return (
    <DesignCard>
      <ShownWithLine
        answer={answer}
        collection={collection}
        entryId={entryId}
        held={held}
        onChanged={onChanged}
      />
      <p className="text-xs leading-relaxed text-muted-foreground">
        {WORDS.followOncePublished(meta.names.plural)}
      </p>
    </DesignCard>
  );
}

/**
 * The entry shown by the site's own page: where, linked, for an entry whose
 * address is known, and the template that would let the collection's entries
 * be designed here instead, where there is one to open or to create.
 */
function ServedBySite({
  answer,
  address,
  collection,
  entryId,
  held,
}: {
  answer: EntryDesignsResponse;
  address: string | null;
  collection: string;
  entryId: string;
  held: boolean;
}): JSX.Element {
  const { meta } = answer;

  return (
    <DesignCard>
      <CardHeading>{WORDS.servedBySiteHeading}</CardHeading>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {WORDS.servedBySite(meta.names.plural)}
        {address === null ? null : (
          <>
            {" "}
            {WORDS.servedAt(meta.names.singular)}{" "}
            <a
              href={address}
              target="_blank"
              rel="noreferrer"
              className="break-words font-medium text-foreground underline underline-offset-2"
            >
              {address}
            </a>
            .
          </>
        )}
      </p>
      <TemplateOffer
        answer={answer}
        collection={collection}
        entryId={entryId}
        held={held}
      />
    </DesignCard>
  );
}

/**
 * The offer's button, the panel's width: a label naming a long collection
 * wraps inside it rather than running past the card.
 */
const OFFER_BUTTON_CLASS = "h-auto w-full whitespace-normal py-1.5";

/**
 * The collection's template to open, or one to create where the author may,
 * for an entry no published template draws; nothing where neither applies.
 * Creating opens the dialog the first template is made from, which opens
 * the builder previewing this entry.
 */
function TemplateOffer({
  answer,
  collection,
  entryId,
  held,
  primary = false,
}: {
  answer: EntryDesignsResponse;
  collection: string;
  entryId: string;
  held: boolean;
  /** Drawn as the card's one call to act, where it explains templates. */
  primary?: boolean;
}): JSX.Element | null {
  const [asking, setAsking] = useState(false);
  const openTemplate = useTemplateOpener(answer, entryId);
  const { meta } = answer;
  const template = meta.template;

  if (template !== null) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={OFFER_BUTTON_CLASS}
        onClick={() => openTemplate(template.id)}
      >
        <LayoutTemplate className="h-4 w-4" aria-hidden="true" />
        {WORDS.openTemplate(template.title)}
      </Button>
    );
  }
  if (!meta.mayCreateTemplate) return null;
  return (
    <>
      <Button
        type="button"
        variant={primary ? "default" : "outline"}
        size="sm"
        className={OFFER_BUTTON_CLASS}
        disabled={held}
        {...(held ? { title: HELD_REASON } : {})}
        onClick={() => setAsking(true)}
      >
        {primary ? null : <Plus className="h-4 w-4" aria-hidden="true" />}
        {WORDS.designEach(meta.names.singular)}
      </Button>
      <TemplateCreateDialog
        open={asking}
        onOpenChange={setAsking}
        facts={{
          collection,
          singular: meta.names.singular,
          plural: meta.names.plural,
          // With no template yet, the address the page builder has for the
          // collection is the one its code sets.
          declaredAddress: meta.address,
          templatesCollection: meta.templatesCollection,
          previewEntry: entryId,
        }}
      />
    </>
  );
}

/**
 * "Make it a template" on an own design's card: what it does, said under the
 * offer, and a confirmation asking the template's name, the entry's title
 * to start with. The confirmation runs the action as a dry run for each name
 * a moment after typing stops, so a name the collection's templates already
 * have, or a design the site would not turn, is said before it is offered;
 * the confirmed action is judged again by the server.
 */
function MakeItATemplate({
  answer,
  collection,
  entryId,
  design,
  held,
  onChanged,
}: {
  answer: EntryDesignsResponse;
  collection: string;
  entryId: string;
  design: EntryDesignItem;
  held: boolean;
  onChanged: () => void;
}): JSX.Element | null {
  const { names, mayMakeTemplate, template } = answer.meta;
  const [open, setOpen] = useState(false);
  // Offered to someone who may make templates, where there is a default
  // for the new template to be an alternate to.
  if (!mayMakeTemplate || template === null) return null;
  return (
    <div className="flex flex-col gap-1 border-t border-border pt-2.5">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={OFFER_BUTTON_CLASS}
        disabled={held}
        {...(held ? { title: HELD_REASON } : {})}
        onClick={() => setOpen(true)}
      >
        <Shapes className="h-4 w-4" aria-hidden="true" />
        {WORDS.makeTemplate}
      </Button>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {WORDS.makeTemplateSays(names.singular, names.plural)}
      </p>
      {/* Mounted only while open, so each opening starts from the design's
        own name and asks the site afresh. */}
      {open ? (
        <MakeTemplateDialog
          names={names}
          collection={collection}
          entryId={entryId}
          title={design.title}
          held={held}
          onClose={() => setOpen(false)}
          onChanged={onChanged}
        />
      ) : null}
    </div>
  );
}

/**
 * The confirmation "Make it a template" opens: the template's name, the
 * design's title to start with, judged by a dry run a moment after typing
 * stops, and the action, judged again by the server when confirmed.
 */
function MakeTemplateDialog({
  names,
  collection,
  entryId,
  title,
  held,
  onClose,
  onChanged,
}: {
  names: EntryDesignsResponse["meta"]["names"];
  collection: string;
  entryId: string;
  title: string;
  held: boolean;
  onClose: () => void;
  onChanged: () => void;
}): JSX.Element {
  const nameId = useId();
  const [name, setName] = useState(title);
  const [asked, setAsked] = useState(title);
  const [making, setMaking] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The name asked about settles a moment after typing stops, so the dry
  // run is not asked once per key.
  useEffect(() => {
    const timer = setTimeout(() => setAsked(name.trim()), 300);
    return () => clearTimeout(timer);
  }, [name]);
  const action = useMemo<TemplateAction | null>(
    () =>
      asked === ""
        ? null
        : {
            kind: "make-entry-design-a-template",
            collection,
            entry: entryId,
            title: asked,
          },
    [asked, collection, entryId]
  );
  const verdict = useDryRunVerdict(action, attempt, WORDS.makeJudgeFailed);
  const settled = asked === name.trim();

  const confirm = (): void => {
    if (action === null) return;
    setMaking(true);
    setRefusal(null);
    runTemplateAction(action)
      .then(
        () => {
          toast.success(WORDS.madeToast(asked));
          onClose();
          onChanged();
        },
        (error: unknown) => setRefusal(reasonOf(error, WORDS.makeFailed))
      )
      .finally(() => setMaking(false));
  };

  return (
    <AlertDialog
      open
      onOpenChange={next => {
        if (!next && !making) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{WORDS.makeTitle}</AlertDialogTitle>
          <AlertDialogDescription>
            {WORDS.makeSays(names.singular, names.plural)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={nameId}>{WORDS.makeName}</Label>
          <Input
            id={nameId}
            value={name}
            maxLength={255}
            disabled={making}
            onChange={event => setName(event.target.value)}
          />
        </div>
        {settled ? (
          <CheckedNotes
            verdict={verdict}
            words={{ judging: WORDS.makeJudging, refused: WORDS.makeRefused }}
            onRetry={() => setAttempt(attempt + 1)}
            refusal={refusal}
          />
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={making}>
            {WORDS.cancel}
          </AlertDialogCancel>
          <Button
            type="button"
            // Offered only once the dry run says the site would accept this
            // name, and never while the document's changes are held.
            disabled={making || held || !settled || verdict.kind !== "allowed"}
            onClick={confirm}
          >
            {making ? WORDS.making : WORDS.makeConfirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * What a confirmation checked first says above its buttons: the dry run's
 * verdict in the site's words, Retry where it could not be asked, and a
 * refusal the confirmed action met after it.
 */
function CheckedNotes({
  verdict,
  words,
  onRetry,
  refusal,
}: {
  verdict: DryRunVerdict;
  words: DryRunWords;
  onRetry: () => void;
  refusal: string | null;
}): JSX.Element {
  return (
    <>
      <DryRunVerdictWords verdict={verdict} words={words} />
      {verdict.kind === "failed" ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          onClick={onRetry}
        >
          {WORDS.retry}
        </Button>
      ) : null}
      {refusal === null ? null : (
        <Alert variant="destructive">
          <AlertDescription>{refusal}</AlertDescription>
        </Alert>
      )}
    </>
  );
}
