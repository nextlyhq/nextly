"use client";

/**
 * Add documents to a release from inside it, several at once, in a sheet
 * from the right with the release still in view beside it.
 *
 * The sheet lists documents from every collection and Single the reader may
 * publish or unpublish, narrowed by a search, a chip (all, one collection, or
 * the Singles) and "Has unpublished changes", each with its state as a chip.
 * A document already in the release, or one the reader may not act on with
 * the chosen action, is listed but cannot be picked, with the reason beside
 * it; changing the action judges the list again. The selection is added in
 * one request, all or none.
 *
 * Documents added to go live may link to documents that will not be live when
 * the release runs. The add's answer names them, so the sheet then offers to
 * add those too, to go live with them, before it closes. Documents added to
 * come down are offered nothing.
 *
 * @module components/features/releases/AddDocumentsDialog
 */

import type { JSX } from "react";
import { useId, useRef, useState } from "react";

import { Check, Search, X } from "@admin/components/icons";
import {
  Badge,
  Button,
  Checkbox,
  Input,
  Label,
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  toast,
} from "@admin/components/ui";
import {
  useAddReleaseMembers,
  useReleaseDocumentNames,
} from "@admin/hooks/queries/useReleases";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { cn } from "@admin/lib/utils";
import type {
  AddedReleaseMember,
  Release,
  ReleaseMemberAction,
} from "@admin/types/releases";

import {
  ADD_DOCUMENTS_SHEET_FRAME,
  ALL_SCOPES,
  chipKey,
  documentKey,
  documentState,
  linkedOffer,
  membersToAdd,
  offersAnything,
  pickRefusal,
  scopeChips,
  type LinkedOffer,
  type PickerDocument,
  type ScopeChip,
} from "./add-documents";
import { useReturnFocusOnClose } from "./dialog-opener";
import { isDefiniteRefusal, releaseErrorMessage } from "./release-error";
import { releaseWhenLine } from "./release-page";
import { readerZone } from "./release-timezone";
import { ReleaseActionChoice } from "./ReleaseActionChoice";
import { useAddDocumentsSources } from "./useAddDocumentsSources";

export interface AddDocumentsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The release, and what its page says of when it runs, which the sheet names. */
  release: Pick<
    Release,
    | "id"
    | "title"
    | "state"
    | "scheduledAt"
    | "timezone"
    | "publishedAt"
    | "updatedAt"
  >;
  /** The documents the release holds that the reader can see, by key. */
  inRelease: ReadonlySet<string>;
  /**
   * Where focus goes back to on close, as read by whatever opened this sheet
   * before its code arrived. The lazy wrapper reads the opener on the click
   * itself: by the time this sheet first renders, the sheet standing in
   * while its code loaded holds focus, so this sheet cannot read it.
   */
  returnFocus?: (event: Event) => void;
}

/** "1 document" or "3 documents". */
function documentsCount(count: number): string {
  return `${count} ${count === 1 ? "document" : "documents"}`;
}

/**
 * The release as the sheet's header names it: its title, then the release
 * page's own line about when it runs ("Goes live …"), where that line has a
 * time, so the sheet and the page beside it never say it two ways.
 */
function releaseLine(release: AddDocumentsDialogProps["release"]): string {
  const named = `to “${release.title}”`;
  const { lead, time } = releaseWhenLine(release, {
    readerZone: readerZone(),
    now: Date.now(),
  });
  return time ? `${named} · ${lead} ${time.local}` : named;
}

export function AddDocumentsDialog({
  open,
  onOpenChange,
  release,
  inRelease,
  returnFocus: givenReturnFocus,
}: AddDocumentsDialogProps): JSX.Element {
  // Focus goes back to what opened the sheet when it closes: the opener its
  // lazy wrapper read, or, rendered directly, the one read here.
  const ownReturnFocus = useReturnFocusOnClose(open);
  const returnFocus = givenReturnFocus ?? ownReturnFocus;
  // The offer replaces the picker once an add has landed, so the sheet keeps
  // which one it shows; reopening it starts at the picker again.
  const [offer, setOffer] = useState<LinkedOffer | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const close = (next: boolean) => {
    if (!next) setOffer(null);
    onOpenChange(next);
  };
  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetContent
        ref={content}
        side="right"
        className={ADD_DOCUMENTS_SHEET_FRAME}
        // The search is where a person starts, so it takes focus as the sheet
        // opens rather than the close control at the top.
        onOpenAutoFocus={event => {
          const search = content.current?.querySelector<HTMLInputElement>(
            'input[type="search"]'
          );
          if (!search) return;
          event.preventDefault();
          search.focus();
        }}
        onCloseAutoFocus={returnFocus}
      >
        {offer === null ? (
          <DocumentPicker
            release={release}
            inRelease={inRelease}
            enabled={open}
            onAdded={(added, landedIn) => {
              const next = linkedOffer(added, landedIn);
              if (offersAnything(next)) setOffer(next);
              else close(false);
            }}
            onCancel={() => close(false)}
          />
        ) : (
          <LinkedDocumentsOffer
            release={release}
            offer={offer}
            onDone={() => close(false)}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

/** The sheet's header: its title, what it adds to, and the close control. */
function SheetTop({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <SheetHeader className="space-y-1 border-b border-border px-5 py-4 text-left">
      <div className="flex items-start justify-between gap-3">
        <SheetTitle className="text-base">{title}</SheetTitle>
        {/* The sheet draws no close control of its own. */}
        <SheetClose asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-mr-2 -mt-1 h-8 w-8 shrink-0 p-0"
            aria-label="Close"
          >
            <X aria-hidden className="h-4 w-4" />
          </Button>
        </SheetClose>
      </div>
      <SheetDescription className="break-words">{description}</SheetDescription>
    </SheetHeader>
  );
}

/**
 * The documents picked so far, by key, and the two ways the set changes: one
 * document picked or unpicked, and dropping every pick a predicate refuses.
 */
function usePickedDocuments() {
  const [picked, setPicked] = useState<Map<string, PickerDocument>>(
    () => new Map()
  );
  const toggle = (document: PickerDocument, on: boolean) => {
    setPicked(current => {
      const next = new Map(current);
      if (on) next.set(documentKey(document), document);
      else next.delete(documentKey(document));
      return next;
    });
  };
  const dropRefused = (refused: (document: PickerDocument) => boolean) => {
    setPicked(
      current =>
        new Map([...current].filter(([, document]) => !refused(document)))
    );
  };
  return { picked, toggle, dropRefused };
}

/** The first screen: the documents, the action, and the one add. */
function DocumentPicker({
  release,
  inRelease,
  enabled,
  onAdded,
  onCancel,
}: {
  release: AddDocumentsDialogProps["release"];
  inRelease: ReadonlySet<string>;
  enabled: boolean;
  onAdded: (added: AddedReleaseMember[], landedIn: ReadonlySet<string>) => void;
  onCancel: () => void;
}) {
  const ids = useId();
  const { can } = useCurrentUserPermissions();
  const [action, setAction] = useState<ReleaseMemberAction>("publish");
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<ScopeChip>(ALL_SCOPES);
  const [pendingOnly, setPendingOnly] = useState(false);
  const { picked, toggle, dropRefused } = usePickedDocuments();
  const sources = useAddDocumentsSources(
    { search, scope, pendingOnly },
    enabled
  );
  const add = useAddReleaseMembers(release.id);

  const refusalOf = (document: PickerDocument, next = action) =>
    pickRefusal(document, next, { can, inRelease });
  // Either action is offered where the reader may take it on any scope listed.
  const canPublishAny = sources.scopes.some(each =>
    can(`publish-${each.slug}`)
  );
  const canUnpublishAny = sources.scopes.some(each =>
    can(`unpublish-${each.slug}`)
  );

  const changeAction = (next: ReleaseMemberAction) => {
    setAction(next);
    // A document the new action may not take is no longer picked.
    dropRefused(document => Boolean(refusalOf(document, next)));
  };

  const submit = () => {
    const chosen = [...picked.values()];
    if (chosen.length === 0) return;
    add.mutate(
      { members: membersToAdd(chosen, action) },
      {
        onSuccess: answer => {
          toast.success(
            `Added ${documentsCount(chosen.length)} to the release.`
          );
          const landedIn = new Set(inRelease);
          for (const document of chosen) landedIn.add(documentKey(document));
          onAdded(answer.item.members, landedIn);
        },
      }
    );
  };

  return (
    // The list scrolls on its own while the window is tall enough to hold the
    // rest around it; below that, the whole sheet scrolls, so its footer and
    // its add stay reachable on a phone held sideways or a page zoomed in.
    <form
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      onSubmit={event => {
        event.preventDefault();
        submit();
      }}
    >
      <SheetTop title="Add documents" description={releaseLine(release)} />

      <PickerFilters
        ids={ids}
        search={search}
        onSearch={setSearch}
        scope={sources.scope}
        onScope={setScope}
        scopes={sources.scopes}
        pendingOnly={pendingOnly}
        onPendingOnly={setPendingOnly}
      />

      <div className="min-h-40 flex-1 overflow-y-auto px-3 py-2">
        <PickerList
          label={`${ids}-list`}
          sources={sources}
          picked={picked}
          refusalOf={refusalOf}
          onToggle={toggle}
        />
      </div>

      <div className="flex flex-col gap-4 border-t border-border px-5 py-4">
        <ReleaseActionChoice
          action={action}
          onChange={changeAction}
          canPublishDocument={canPublishAny}
          canUnpublishDocument={canUnpublishAny}
          subject="the documents"
          heldSubject="any of these documents"
        />
        {add.isError ? <AddFailure error={add.error} /> : null}
        <PickerFooter
          count={picked.size}
          adding={add.isPending}
          onCancel={onCancel}
        />
      </div>
    </form>
  );
}

/**
 * One chip over the list. Its state is said by `aria-pressed` and drawn with
 * a check as well as its fill, so a chosen chip never reads by colour alone.
 */
function FilterChip({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "inline-flex h-7 items-center gap-1 rounded-full border px-3 text-xs font-medium transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        // A site's brand may make accent a strong colour, so an unpressed
        // chip's hover is a light wash of primary, as the admin's lists use.
        pressed
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-card text-foreground hover:bg-primary/5"
      )}
    >
      {pressed ? <Check aria-hidden className="h-3 w-3" /> : null}
      {children}
    </button>
  );
}

/** The search, the collection chips and Has unpublished changes. */
function PickerFilters({
  ids,
  search,
  onSearch,
  scope,
  onScope,
  scopes,
  pendingOnly,
  onPendingOnly,
}: {
  ids: string;
  search: string;
  onSearch: (search: string) => void;
  scope: ScopeChip;
  onScope: (scope: ScopeChip) => void;
  scopes: ReturnType<typeof useAddDocumentsSources>["scopes"];
  pendingOnly: boolean;
  onPendingOnly: (pendingOnly: boolean) => void;
}) {
  const chosen = chipKey(scope);
  return (
    <div className="flex flex-col gap-3 border-b border-border px-5 py-4">
      <div className="relative">
        <Label htmlFor={`${ids}-search`} className="sr-only">
          Find a document
        </Label>
        <Search
          aria-hidden
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          id={`${ids}-search`}
          type="search"
          placeholder="Find a document"
          className="pl-9"
          value={search}
          onChange={event => onSearch(event.target.value)}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="group"
          aria-label="Collection"
          className="flex flex-wrap gap-2"
        >
          {scopeChips(scopes).map(each => (
            <FilterChip
              key={each.key}
              pressed={each.key === chosen}
              onClick={() => onScope(each.chip)}
            >
              {each.label}
            </FilterChip>
          ))}
        </div>
        <FilterChip
          pressed={pendingOnly}
          onClick={() => onPendingOnly(!pendingOnly)}
        >
          Has unpublished changes
        </FilterChip>
      </div>
    </div>
  );
}

/**
 * Why the add failed: a refusal the server gave, with nothing added, or no
 * answer at all, when whether anything was added is not known.
 */
function AddFailure({ error }: { error: unknown }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {isDefiniteRefusal(error)
        ? `${releaseErrorMessage(error, "The documents could not be added.")} Nothing was added.`
        : "No answer came back. Check the release's documents before trying again."}
    </p>
  );
}

/** How many are picked, Cancel, and the add, named by how many it adds. */
function PickerFooter({
  count,
  adding,
  onCancel,
}: {
  count: number;
  adding: boolean;
  onCancel: () => void;
}) {
  let addLabel = `Add ${documentsCount(count)}`;
  if (adding) addLabel = "Adding…";
  else if (count === 0) addLabel = "Add documents";
  return (
    <SheetFooter className="items-center gap-2 sm:justify-between sm:space-x-0">
      <p role="status" className="text-sm text-muted-foreground">
        {count === 0 ? "None picked" : `${count} picked`}
      </p>
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={adding}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={count === 0 || adding}>
          {addLabel}
        </Button>
      </div>
    </SheetFooter>
  );
}

/** One listed document: its box, its name, where it is from, and its state. */
function PickerRow({
  id,
  document,
  picked,
  refusal,
  onToggle,
}: {
  id: string;
  document: PickerDocument;
  picked: boolean;
  refusal: string | null;
  onToggle: (document: PickerDocument, on: boolean) => void;
}) {
  const state = documentState(document);
  return (
    <li
      className={cn(
        "flex items-start gap-3 rounded-md px-2 py-2",
        // A picked row is marked as the admin's lists mark a selected row:
        // a light wash of primary, which keeps its muted lines readable in
        // both modes whatever colour a site's brand gives accent.
        picked && "bg-primary/5"
      )}
    >
      <Checkbox
        id={id}
        checked={picked}
        disabled={refusal !== null}
        aria-describedby={refusal ? `${id}-held` : undefined}
        onCheckedChange={next => onToggle(document, next === true)}
        className="mt-0.5"
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <Label
          htmlFor={id}
          className={cn(
            "break-words font-medium",
            refusal !== null && "text-muted-foreground"
          )}
        >
          {document.title}
        </Label>
        <span className="text-xs text-muted-foreground">
          {document.scopeLabel}
        </span>
        {refusal ? (
          <span id={`${id}-held`} className="text-xs text-muted-foreground">
            {refusal}
          </span>
        ) : null}
      </div>
      {state ? (
        <Badge variant={state.tone} className="shrink-0 whitespace-nowrap">
          {state.label}
        </Badge>
      ) : null}
    </li>
  );
}

/** The listed documents, each pickable or held with its reason. */
function PickerList({
  label,
  sources,
  picked,
  refusalOf,
  onToggle,
}: {
  label: string;
  sources: ReturnType<typeof useAddDocumentsSources>;
  picked: ReadonlyMap<string, PickerDocument>;
  refusalOf: (document: PickerDocument) => string | null;
  onToggle: (document: PickerDocument, on: boolean) => void;
}) {
  if (sources.isError) {
    return (
      <p role="alert" className="px-2 text-sm text-destructive">
        The documents could not be loaded.
      </p>
    );
  }
  if (sources.isPending) {
    return (
      <p role="status" className="px-2 text-sm text-muted-foreground">
        Loading documents…
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {sources.documents.length === 0 ? (
        <p className="px-2 text-sm text-muted-foreground">
          No documents match. Try another search or collection.
        </p>
      ) : (
        <ul aria-label="Documents" className="flex flex-col gap-0.5">
          {sources.documents.map(document => {
            const key = documentKey(document);
            return (
              <PickerRow
                key={key}
                id={`${label}-${key}`}
                document={document}
                picked={picked.has(key)}
                refusal={refusalOf(document)}
                onToggle={onToggle}
              />
            );
          })}
        </ul>
      )}
      {sources.truncated.length > 0 ? (
        <p className="px-2 text-xs text-muted-foreground">
          More in {sources.truncated.join(", ")}. Search to narrow them.
        </p>
      ) : null}
      {sources.unread.length > 0 ? (
        <p className="px-2 text-xs text-muted-foreground">
          Documents from {sources.unread.join(", ")} couldn&apos;t be loaded.
        </p>
      ) : null}
      {sources.changesUnknown ? (
        <p className="px-2 text-xs text-muted-foreground">
          Whether published documents have unpublished changes couldn&apos;t be
          checked, so their state isn&apos;t shown.
        </p>
      ) : null}
      {sources.singlesUnfiltered ? (
        <p className="px-2 text-xs text-muted-foreground">
          The unpublished-changes filter doesn&apos;t apply to Singles yet: they
          are listed whatever their changes.
        </p>
      ) : null}
    </div>
  );
}

/**
 * The second screen, after documents went in to go live: the documents they
 * link to that will not be live when the release runs, offered to go live
 * with them. "Not now" adds nothing more.
 */
function LinkedDocumentsOffer({
  release,
  offer,
  onDone,
}: {
  release: AddDocumentsDialogProps["release"];
  offer: LinkedOffer;
  onDone: () => void;
}) {
  const add = useAddReleaseMembers(release.id);
  const names = useReleaseDocumentNames(release.id, offer.links);
  const offered = offer.links.length;
  const addLinked = () =>
    add.mutate(
      {
        members: offer.links.map(link => ({
          scopeKind: link.scopeKind,
          scopeSlug: link.scopeSlug,
          entryId: link.entryId,
          action: "publish",
        })),
      },
      {
        onSuccess: () => {
          toast.success(`Added ${documentsCount(offered)} to go live too.`);
          onDone();
        },
      }
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <SheetTop
        title="Linked documents that won’t be live"
        description={`The documents you added link to these, which will not be live when “${release.title}” runs.${offered > 0 ? " Add them to go live with it?" : ""}`}
      />
      <div className="flex min-h-40 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
        {offered > 0 ? (
          <ul
            aria-label="Linked documents"
            className="flex flex-col divide-y divide-border rounded-md border border-border"
          >
            {offer.links.map(link => (
              <li key={documentKey(link)} className="flex flex-col px-3 py-2">
                <span className="break-words text-sm">
                  {names.documentOf(link)?.title ??
                    (names.isPending(link.scopeSlug) ? "Loading…" : "Untitled")}
                </span>
                <span className="text-xs text-muted-foreground">
                  {names.scopeNamesOf(link.scopeSlug)?.singular ??
                    link.scopeSlug}{" "}
                  · linked from {link.fields.join(", ")}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <OfferCounts offer={offer} />
        {add.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {isDefiniteRefusal(add.error)
              ? `${releaseErrorMessage(add.error, "The linked documents could not be added.")} Nothing more was added.`
              : "No answer came back. Check the release's documents before trying again."}
          </p>
        ) : null}
      </div>
      <SheetFooter className="gap-2 border-t border-border px-5 py-4 sm:space-x-0">
        {offered > 0 ? (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={add.isPending}
              onClick={onDone}
            >
              Not now
            </Button>
            <Button type="button" disabled={add.isPending} onClick={addLinked}>
              {add.isPending ? "Adding…" : `Add ${documentsCount(offered)}`}
            </Button>
          </>
        ) : (
          <Button type="button" onClick={onDone}>
            Done
          </Button>
        )}
      </SheetFooter>
    </div>
  );
}

/** What the offer can only count: links the reader cannot see, or that are gone. */
function OfferCounts({ offer }: { offer: LinkedOffer }) {
  const lines = [
    offer.hiddenCount > 0
      ? `${offer.hiddenCount} more ${offer.hiddenCount === 1 ? "link goes" : "links go"} to documents you cannot view.`
      : null,
    offer.inHiddenFields > 0
      ? `${offer.inHiddenFields} more ${offer.inHiddenFields === 1 ? "link is" : "links are"} in fields you cannot view.`
      : null,
    offer.deletedCount > 0
      ? `${offer.deletedCount} ${offer.deletedCount === 1 ? "link goes" : "links go"} to documents that no longer exist.`
      : null,
  ].filter((line): line is string => line !== null);
  if (lines.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      {lines.map(line => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}
