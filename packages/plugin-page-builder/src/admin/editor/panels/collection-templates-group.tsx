"use client";

/**
 * The Pages panel's "Collection templates" group: every collection template,
 * beside the pages and the header & footer sets, each with a small picture of
 * its published design, its collection's name and how many entries it draws.
 * A row opens the template in the builder, and says "No address" while the
 * page builder serves its collection nowhere, so no entry is a page yet.
 *
 * "+ New collection template" is offered only while some collection has no
 * template and the author may make one, and offers only those collections:
 * first the ones that have pages (`collectionHasPages`: an address in code
 * or the site's own route), then every other one a template could draw under
 * "Other collections", so a Schema Builder collection meant for pages gets
 * its first template here. Choosing one opens the dialog its template is
 * made from (`TemplateCreateDialog`), which opens it in the builder,
 * previewing the most recent entry.
 *
 * With no template yet, the group says what one is, in the same line and
 * picture as an entry's Design card, with "+ Design how each post looks"
 * for each collection that has pages, which opens the same dialog.
 *
 * Hidden from an author who may not read templates: the read is refused, and
 * the group is not drawn at all.
 *
 * @module admin/editor/panels/collection-templates-group
 */
import { ReuseMark } from "@nextlyhq/builder";
import { GroupToggle, type GroupFolds } from "@nextlyhq/builder/shell";
import { navigateTo, usePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@nextlyhq/ui";
import { Plus } from "lucide-react";
import * as React from "react";

import { PAGE_BUILDER_PLUGIN_NAME } from "../../../library-contract";
import {
  TEMPLATE_COLLECTION_CHOICES_ROUTE_PATH,
  type TemplateCollectionChoice,
  type TemplateCollectionChoicesResponse,
} from "../../../templates/template-actions-contract";
import {
  TEMPLATES_PANEL_ROUTE_PATH,
  type CollectionWithPages,
  type PanelTemplate,
  type TemplatesPanelResponse,
} from "../../../templates/templates-panel-contract";
import {
  builderHref,
  OWN_DESIGN_WORDS,
  TEMPLATE_INTRO_WORDS,
} from "../../entry-designs-client";
import { useDocumentPictures } from "../../header-footer-pictures";
import { useRefreshOnReturn } from "../../refresh-on-return";
import {
  TemplateCreateDialog,
  type TemplateCreateFacts,
} from "../../TemplateCreateDialog";
import { TemplateIntro } from "../../TemplateIntro";

/** The group's key in the panel's fold memory, and where a reveal finds it. */
export const TEMPLATES_GROUP = "collection-templates";

/**
 * How many entries a template draws, said as an author reads it, and that
 * its collection has no address where the panel's read says it has none.
 */
function noteOf(template: PanelTemplate): string {
  const { entries } = template.use;
  const use = `Used by ${String(entries)} ${entries === 1 ? "entry" : "entries"}`;
  const state = template.published ? use : `${use} · Draft`;
  return template.address === null ? `${state} · No address` : state;
}

/** Whether a failed read was the author being refused. */
function refused(error: unknown): boolean {
  return (error as { status?: unknown } | null)?.status === 403;
}

/**
 * The group, folding as the panel's other groups do.
 *
 * @param folds - the panel's fold memory, kept per author
 */
export function CollectionTemplatesGroup({
  folds,
}: {
  readonly folds: GroupFolds;
}): React.JSX.Element | null {
  const read = usePluginRoute<TemplatesPanelResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: TEMPLATES_PANEL_ROUTE_PATH,
    staleTime: 0,
  });
  // The collections a template may draw, answered only to an author who may
  // make or change templates: the offer of a new one follows from it.
  const choices = usePluginRoute<TemplateCollectionChoicesResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: TEMPLATE_COLLECTION_CHOICES_ROUTE_PATH,
    staleTime: 0,
  });
  const refetchTemplates = read.refetch;
  const refetchChoices = choices.refetch;
  const refresh = React.useCallback(() => {
    refetchTemplates();
    refetchChoices();
  }, [refetchTemplates, refetchChoices]);
  // A template made or published in another tab shows on return.
  useRefreshOnReturn(true, refresh);
  const picture = useDocumentPictures(
    read.data?.meta.definitions ?? {},
    read.data !== undefined
  );
  if (read.error !== null && refused(read.error)) return null;

  const items = read.data?.items ?? [];
  const drawn = new Set(items.map(item => item.collection));
  const without = (choices.data?.items ?? []).filter(
    choice => !drawn.has(choice.slug)
  );
  const open = !folds.folded.has(TEMPLATES_GROUP);
  return (
    <section
      aria-label="Collection templates"
      className="grid gap-1.5"
      data-pages-group={TEMPLATES_GROUP}
    >
      <GroupToggle
        heading="Collection templates"
        count={items.length}
        open={open}
        onToggle={() => folds.onFold(TEMPLATES_GROUP, open)}
      />
      {open ? (
        <GroupBody read={read} picture={picture} without={without} />
      ) : null}
    </section>
  );
}

/** The group's rows, or what stands in for them while they cannot be shown. */
function GroupBody({
  read,
  picture,
  without,
}: {
  read: ReturnType<typeof usePluginRoute<TemplatesPanelResponse>>;
  picture: ReturnType<typeof useDocumentPictures>;
  without: readonly TemplateCollectionChoice[];
}): React.JSX.Element | null {
  if (read.error !== null) {
    return (
      <div className="grid justify-items-start gap-2 text-sm text-muted-foreground">
        <p>Couldn&rsquo;t load the collection templates.</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={read.refetch}
        >
          Retry
        </Button>
      </div>
    );
  }
  if (read.data === undefined) return null;
  return <GroupRows data={read.data} picture={picture} without={without} />;
}

/** The group's rows, its offers of a first template, and their dialog. */
function GroupRows({
  data,
  picture,
  without,
}: {
  data: TemplatesPanelResponse;
  picture: ReturnType<typeof useDocumentPictures>;
  without: readonly TemplateCollectionChoice[];
}): React.JSX.Element {
  const { items, meta } = data;
  const paged = new Map(
    meta.withPages.map(entry => [entry.collection, entry] as const)
  );
  // The dialog's facts, taken as the collection is chosen, so a refresh of
  // the panel while it is open (the template it made now listed) keeps it.
  const [asking, setAsking] = React.useState<TemplateCreateFacts | null>(null);
  const ask = (slug: string): void => {
    const choice = without.find(each => each.slug === slug);
    if (choice === undefined) return;
    setAsking({
      collection: choice.slug,
      singular: choice.singular,
      plural: choice.label,
      // With no template yet, the address the page builder has for a
      // collection with pages is the one its code sets.
      declaredAddress: paged.get(choice.slug)?.address ?? null,
      templatesCollection: meta.templatesCollection,
      // From the panel, the builder previews the most recent entry.
      previewEntry: null,
    });
  };
  const dialog =
    asking === null ? null : (
      <TemplateCreateDialog
        open
        onOpenChange={next => {
          if (!next) setAsking(null);
        }}
        facts={asking}
      />
    );
  // Offered to an author who may create a template, for the collections
  // that have none: those with pages first, then the others.
  const add =
    !meta.canCreateTemplates || without.length === 0 ? null : (
      <NewTemplateMenu
        withPages={without.filter(each => paged.has(each.slug))}
        others={without.filter(each => !paged.has(each.slug))}
        onChoose={ask}
      />
    );
  if (items.length === 0) {
    const offerable = new Set(without.map(each => each.slug));
    // The dialog first in both shapes of the group, so a refresh that
    // lists the template it just made keeps it, and what it holds.
    return (
      <>
        {dialog}
        <EmptyGroup
          withPages={meta.withPages}
          offered={
            meta.canCreateTemplates
              ? meta.withPages.filter(entry => offerable.has(entry.collection))
              : []
          }
          onChoose={ask}
          add={add}
        />
      </>
    );
  }
  return (
    <>
      {dialog}
      <ul aria-label="Collection templates" className="grid gap-0.5">
        {items.map(template => (
          <TemplateRow
            key={template.id}
            template={template}
            picture={
              template.document === null ? null : picture([template.document])
            }
            onOpen={() =>
              navigateTo(builderHref(meta.templatesCollection, template.id))
            }
          />
        ))}
        {add === null ? null : <li>{add}</li>}
      </ul>
    </>
  );
}

/** One template's row: its picture, its collection and what it draws. */
function TemplateRow({
  template,
  picture,
  onOpen,
}: {
  template: PanelTemplate;
  picture: React.ReactNode;
  onOpen: () => void;
}): React.JSX.Element {
  const note = noteOf(template);
  const familyId = React.useId();
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        // Linked: said after the row's name, as its mark shows it.
        aria-describedby={familyId}
        className="flex w-full min-w-0 items-center gap-2.5 rounded-md px-1.5 py-1 text-left text-sm hover:bg-[color:var(--nx-builder-hover)]"
      >
        <span
          aria-hidden="true"
          className="h-[30px] w-[46px] shrink-0 overflow-hidden rounded-sm border border-[color:var(--nx-builder-border)]"
        >
          {picture}
        </span>
        <span className="grid min-w-0">
          <span className="truncate font-medium">
            {template.collectionLabel}
          </span>
          <span className="truncate text-xs text-muted-foreground">{note}</span>
        </span>
        <span aria-hidden="true" className="ml-auto flex shrink-0">
          <ReuseMark family="linked" id={familyId} />
        </span>
      </button>
    </li>
  );
}

/**
 * The group with no template yet: what a collection template is, named for
 * the first collection that has pages (or any entry, where none has), and
 * "+ Design how each post looks" for each collection with pages the author
 * may give one, then the menu of every collection.
 */
function EmptyGroup({
  withPages,
  offered,
  onChoose,
  add,
}: {
  withPages: readonly CollectionWithPages[];
  offered: readonly CollectionWithPages[];
  /** Ask for `collection`'s first template, in the dialog. */
  onChoose: (collection: string) => void;
  add: React.ReactNode;
}): React.JSX.Element {
  const named = withPages[0];
  return (
    <div className="grid gap-2 px-1.5 pb-1">
      <TemplateIntro
        singular={named?.label ?? TEMPLATE_INTRO_WORDS.anyEntry}
        address={named?.address ?? null}
        place="panel"
      />
      {offered.length === 0 ? null : (
        <div className="grid justify-items-start gap-1">
          {offered.map(entry => (
            <Button
              key={entry.collection}
              type="button"
              size="sm"
              variant="outline"
              className="h-auto whitespace-normal py-1 text-left"
              onClick={() => onChoose(entry.collection)}
            >
              <Plus aria-hidden="true" className="size-3.5" />
              {OWN_DESIGN_WORDS.designEach(entry.label)}
            </Button>
          ))}
        </div>
      )}
      {add}
    </div>
  );
}

/**
 * "+ New collection template": the collections with no template, those
 * with pages first and the rest under "Other collections", and the one
 * chosen asked for in the dialog its first template is made from.
 */
function NewTemplateMenu({
  withPages,
  others,
  onChoose,
}: {
  withPages: readonly TemplateCollectionChoice[];
  others: readonly TemplateCollectionChoice[];
  /** Ask for `collection`'s first template, in the dialog. */
  onChoose: (collection: string) => void;
}): React.JSX.Element {
  const othersHeading = React.useId();
  const item = (choice: TemplateCollectionChoice) => (
    <DropdownMenuItem key={choice.slug} onSelect={() => onChoose(choice.slug)}>
      {choice.label}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-sm text-muted-foreground hover:bg-[color:var(--nx-builder-hover)] hover:text-[color:var(--nx-builder-text)]"
        >
          <Plus aria-hidden="true" className="size-3.5" />
          New collection template
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {withPages.map(item)}
        {others.length === 0 ? null : (
          // A group named by its heading, so a screen reader announces the
          // heading as the arrow keys enter the other collections.
          <DropdownMenuGroup aria-labelledby={othersHeading}>
            <DropdownMenuLabel
              id={othersHeading}
              className="text-xs text-muted-foreground"
            >
              {TEMPLATE_INTRO_WORDS.otherCollections}
            </DropdownMenuLabel>
            {others.map(item)}
          </DropdownMenuGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
