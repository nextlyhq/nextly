"use client";

/**
 * The Pages panel's "Collection templates" group: every collection template,
 * beside the pages and the header & footer sets, each with a small picture of
 * its published design, its collection's name and how many entries it draws.
 * A row opens the template in the builder, and says "No address" while the
 * page builder serves its collection nowhere, so no entry is a page yet.
 *
 * A collection's templates are listed together, its default first, named
 * by the collection and marked "Default" where it has others, then its
 * alternates by their own names: the templates an entry picks among in its
 * Design section.
 *
 * "+ New collection template" is offered while some collection with a
 * public address may get a template and the author may make one, and offers
 * only those collections (`collectionHasPages`: an address in code, the page
 * builder's or the site's own route): a collection with no template gets
 * its first, its default; one that has its default gets another, a named
 * alternate, asked for by name in the same dialog. A collection with no public address,
 * a data-only one such as Categories or a form's submissions, is never
 * suggested: its entries are not pages, so a template there would draw
 * nothing. One can still be made on purpose from the Collection templates
 * list, where its Address is set. Choosing one opens the dialog its template
 * is made from (`TemplateCreateDialog`), which opens it in the builder,
 * previewing the most recent entry.
 *
 * With no template yet, the group says what one is, in the same line and
 * picture as an entry's Design card, with "+ Design how each post looks"
 * for each collection that has pages, which opens the same dialog, and no
 * menu beside them, which would only repeat them.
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
  DropdownMenuItem,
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
function noteOf(template: PanelTemplate, hasAlternates: boolean): string {
  const { entries } = template.use;
  const use = `Used by ${String(entries)} ${entries === 1 ? "entry" : "entries"}`;
  const marked =
    !template.alternate && hasAlternates ? `Default · ${use}` : use;
  const state = template.published ? marked : `${marked} · Draft`;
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
  const allChoices = choices.data?.items ?? [];
  const without = allChoices.filter(choice => !drawn.has(choice.slug));
  // The collections that have their default, which a new template joins as
  // an alternate.
  const withDefault = allChoices.filter(choice => drawn.has(choice.slug));
  const open = !folds.folded.has(TEMPLATES_GROUP);
  return (
    <section
      aria-label="Collection templates"
      className="nx-pb-templates-group"
      data-pages-group={TEMPLATES_GROUP}
    >
      <GroupToggle
        heading="Collection templates"
        count={items.length}
        open={open}
        onToggle={() => folds.onFold(TEMPLATES_GROUP, open)}
      />
      {open ? (
        <GroupBody
          read={read}
          picture={picture}
          without={without}
          withDefault={withDefault}
        />
      ) : null}
    </section>
  );
}

/** The group's rows, or what stands in for them while they cannot be shown. */
function GroupBody({
  read,
  picture,
  without,
  withDefault,
}: {
  read: ReturnType<typeof usePluginRoute<TemplatesPanelResponse>>;
  picture: ReturnType<typeof useDocumentPictures>;
  without: readonly TemplateCollectionChoice[];
  withDefault: readonly TemplateCollectionChoice[];
}): React.JSX.Element | null {
  if (read.error !== null) {
    return (
      <div className="nx-pb-pages__failed">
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
  return (
    <GroupRows
      data={read.data}
      picture={picture}
      without={without}
      withDefault={withDefault}
    />
  );
}

/** The group's rows, its offers of a first template, and their dialog. */
function GroupRows({
  data,
  picture,
  without,
  withDefault,
}: {
  data: TemplatesPanelResponse;
  picture: ReturnType<typeof useDocumentPictures>;
  without: readonly TemplateCollectionChoice[];
  withDefault: readonly TemplateCollectionChoice[];
}): React.JSX.Element {
  const { items, meta } = data;
  const paged = new Map(
    meta.withPages.map(entry => [entry.collection, entry] as const)
  );
  // The dialog's facts, taken as the collection is chosen, so a refresh of
  // the panel while it is open (the template it made now listed) keeps it.
  const [asking, setAsking] = React.useState<TemplateCreateFacts | null>(null);
  const ask = (slug: string): void => {
    const choice =
      without.find(each => each.slug === slug) ??
      withDefault.find(each => each.slug === slug);
    if (choice === undefined) return;
    // A collection with its default gets an alternate, named in the dialog.
    const fallback = items.find(
      item => item.collection === slug && !item.alternate
    );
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
      ...(fallback === undefined
        ? {}
        : { alternateTo: { defaultTitle: fallback.title } }),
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
        />
      </>
    );
  }
  // Offered to an author who may create a template, for the collections
  // that have none and have pages; a collection with no public address is
  // never suggested. With no template yet, the group's own offers above
  // already name each of these, so the menu is drawn only beside rows.
  const suggested = without.filter(each => paged.has(each.slug));
  const another = withDefault.filter(each => paged.has(each.slug));
  const add =
    !meta.canCreateTemplates ||
    (suggested.length === 0 && another.length === 0) ? null : (
      <NewTemplateMenu choices={suggested} another={another} onChoose={ask} />
    );
  const hasAlternates = new Set(
    items.filter(item => item.alternate).map(item => item.collection)
  );
  return (
    <>
      {dialog}
      <ul
        aria-label="Collection templates"
        className="nx-pb-templates-group__list"
      >
        {items.map(template => (
          <TemplateRow
            key={template.id}
            template={template}
            hasAlternates={hasAlternates.has(template.collection)}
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
  hasAlternates,
  picture,
  onOpen,
}: {
  template: PanelTemplate;
  /** Whether its collection has alternates, so its default is marked. */
  hasAlternates: boolean;
  picture: React.ReactNode;
  onOpen: () => void;
}): React.JSX.Element {
  const note = noteOf(template, hasAlternates);
  const familyId = React.useId();
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        // Linked: said after the row's name, as its mark shows it.
        aria-describedby={familyId}
        className="nx-pb-templates-group__row"
      >
        <span aria-hidden="true" className="nx-pb-templates-group__picture">
          {picture}
        </span>
        <span className="nx-pb-templates-group__words">
          <span className="nx-pb-templates-group__name">
            {/* A default is named by its collection, an alternate by its own
              name, the one entries pick it by. */}
            {template.alternate ? template.title : template.collectionLabel}
          </span>
          {/* Cut short where the panel is narrow, so its whole text is its
            title as well. */}
          <span className="nx-pb-templates-group__note" title={note}>
            {note}
          </span>
        </span>
        <span aria-hidden="true" className="nx-pb-templates-group__mark">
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
 * may give one. No "+ New collection template" menu: it would list the same
 * collections again.
 */
function EmptyGroup({
  withPages,
  offered,
  onChoose,
}: {
  withPages: readonly CollectionWithPages[];
  offered: readonly CollectionWithPages[];
  /** Ask for `collection`'s first template, in the dialog. */
  onChoose: (collection: string) => void;
}): React.JSX.Element {
  const named = withPages[0];
  return (
    <div className="nx-pb-templates-group__empty">
      <TemplateIntro
        singular={named?.label ?? TEMPLATE_INTRO_WORDS.anyEntry}
        address={named?.address ?? null}
        place="panel"
      />
      {offered.length === 0 ? null : (
        <div className="nx-pb-templates-group__offers">
          {offered.map(entry => (
            <Button
              key={entry.collection}
              type="button"
              size="sm"
              variant="outline"
              className="nx-pb-templates-group__offer"
              onClick={() => onChoose(entry.collection)}
            >
              <Plus aria-hidden="true" className="nx-pb-pages__new-icon" />
              {OWN_DESIGN_WORDS.designEach(entry.label)}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * "+ New collection template": the collections with pages and no template,
 * then those with their default, each offered another template, and the one
 * chosen asked for in the dialog its template is made from.
 */
function NewTemplateMenu({
  choices,
  another,
  onChoose,
}: {
  choices: readonly TemplateCollectionChoice[];
  /** The collections with their default, offered an alternate. */
  another: readonly TemplateCollectionChoice[];
  /** Ask for a template of `collection`, in the dialog. */
  onChoose: (collection: string) => void;
}): React.JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="nx-pb-templates-group__new">
          <Plus aria-hidden="true" className="nx-pb-pages__new-icon" />
          New collection template
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        // Outside the panel: the builder's tokens its items are drawn with.
        className="nx-builder-tokens"
      >
        {choices.map(choice => (
          <DropdownMenuItem
            key={choice.slug}
            onSelect={() => onChoose(choice.slug)}
          >
            {choice.label}
          </DropdownMenuItem>
        ))}
        {another.map(choice => (
          <DropdownMenuItem
            key={choice.slug}
            onSelect={() => onChoose(choice.slug)}
          >
            {OWN_DESIGN_WORDS.anotherTemplate(choice.label)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
