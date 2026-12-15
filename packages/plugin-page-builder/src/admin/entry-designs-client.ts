"use client";

/**
 * The admin's side of an entry's own design: the one read every surface
 * draws from, the template actions it runs, and the words they all say.
 *
 * One read for a collection (`GET /templates/entry-designs`), cached by its
 * path, so the entry's Design section, every cell of the entry list's Design
 * column and the template's own designs share one request where they are
 * on screen together, and a write here asks it again for all of them.
 *
 * The words live here so the entry page, the list, the template and the
 * dialogs call one thing by one name: "own design", and the template by its
 * own title.
 *
 * @module admin/entry-designs-client
 */
import {
  apiErrorMessage,
  navigateTo,
  readPluginRoute,
  usePluginRoute,
  writePluginRoute,
  type PluginRouteRead,
} from "@nextlyhq/plugin-sdk/admin";

import { BUILDER_VIEW_PATH } from "../builder-view";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import {
  entryDesignPath,
  entryDesignsForEntriesPath,
  entryDesignsPath,
  entryDesignsPathForTemplate,
  type EntryDesignItem,
  type EntryDesignsResponse,
} from "../templates/entry-designs-contract";
import {
  TEMPLATE_ACTIONS_ROUTE_PATH,
  type ArticlePart,
  type TemplateAction,
  type TemplateActionResult,
} from "../templates/template-actions-contract";
import { TEMPLATE_ROUTING_WORDS } from "../templates/template-routing-words";

export type { EntryDesignItem, EntryDesignsResponse };

/**
 * The own designs of `collection`'s entries, its template and its names.
 * Asked again on every mount: an author gives or removes an own design on
 * one screen and opens the next expecting to see it.
 */
export function useEntryDesigns(
  collection: string | undefined
): PluginRouteRead<EntryDesignsResponse> {
  return usePluginRoute<EntryDesignsResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: entryDesignsPath(collection ?? ""),
    enabled: collection !== undefined && collection !== "",
    staleTime: 0,
  });
}

/**
 * One entry's own design, or none, with the same `meta`: answered by the
 * entry's key, so whether it has one never rests on the capped list.
 */
export function useEntryDesign(
  collection: string,
  entryId: string
): PluginRouteRead<EntryDesignsResponse> {
  return usePluginRoute<EntryDesignsResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: entryDesignPath(collection, entryId),
    enabled: collection !== "" && entryId !== "",
    staleTime: 0,
  });
}

/**
 * The entry's own page as the site answers it now: what "View page" opens
 * when pressed, so a slug saved since the card was read is followed. Null
 * where the entry has no page now.
 */
export async function currentEntryPage(
  collection: string,
  entryId: string
): Promise<string | null> {
  const read = await readPluginRoute<EntryDesignsResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: entryDesignPath(collection, entryId),
  });
  return read?.meta.entryPage ?? null;
}

/**
 * The own designs of some of `collection`'s entries, answered by their keys
 * in one request: the rows a list has on screen, whose designs may lie past
 * the capped list. Held while no entry is named.
 */
export function useEntriesDesigns(
  collection: string,
  entries: readonly string[]
): PluginRouteRead<EntryDesignsResponse> {
  return usePluginRoute<EntryDesignsResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: entryDesignsForEntriesPath(collection, entries),
    enabled: collection !== "" && entries.length > 0,
    staleTime: 0,
  });
}

/**
 * The same read for the collection template `id` is about: the one it
 * draws, or, for an entry's own design, the one whose entry it serves.
 */
export function useTemplateDesigns(
  id: string | undefined
): PluginRouteRead<EntryDesignsResponse> {
  return usePluginRoute<EntryDesignsResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: entryDesignsPathForTemplate(id ?? ""),
    enabled: id !== undefined && id !== "",
    staleTime: 0,
  });
}

/** Read the own designs of `collection` once, outside React. */
export function readCollectionDesigns(
  collection: string
): Promise<EntryDesignsResponse | undefined> {
  return readPluginRoute<EntryDesignsResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: entryDesignsPath(collection),
  });
}

/** The template actions route's answer, inside the mutation envelope. */
interface ActionEnvelope {
  readonly message: string;
  readonly item: TemplateActionResult;
}

/** Run one template action as the signed-in author. */
export async function runTemplateAction(
  action: TemplateAction,
  dryRun = false
): Promise<TemplateActionResult | undefined> {
  const answer = await writePluginRoute<ActionEnvelope>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: TEMPLATE_ACTIONS_ROUTE_PATH,
    body: dryRun ? { action, dryRun } : { action },
  });
  return answer?.item;
}

/** A refusal's own words, or `fallback`. */
export function reasonOf(error: unknown, fallback: string): string {
  return error instanceof Error ? apiErrorMessage(error, fallback) : fallback;
}

/** Where a template, or an own design, opens in the builder. */
export function builderHref(templates: string, id: string): string {
  return `/admin/collections/${encodeURIComponent(templates)}/${encodeURIComponent(id)}/${BUILDER_VIEW_PATH}`;
}

/** Where an entry opens. */
export function entryHref(collection: string, id: string): string {
  return `/admin/collections/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`;
}

/** Open an address inside the admin. */
export function openInAdmin(href: string): void {
  navigateTo(href);
}

/** This entry's own design, if the read lists it. */
export function designOf(
  answer: EntryDesignsResponse | undefined,
  entryId: string
): EntryDesignItem | undefined {
  return answer?.items.find(item => item.entryId === entryId);
}

/**
 * A collection's name inside a sentence: lowercased where it is an ordinary
 * word ("Post" → "post"), kept where it reads as a name or an acronym
 * ("FAQ", "iPhone guide").
 */
export function inSentence(label: string): string {
  const [first, second] = [...label];
  if (first === undefined) return label;
  const ordinary =
    first === first.toUpperCase() &&
    first !== first.toLowerCase() &&
    (second === undefined || second === second.toLowerCase());
  return ordinary ? first.toLowerCase() + label.slice(first.length) : label;
}

/**
 * A collection template named inside a sentence: "the Blog post template",
 * or "the Post template" where its title already ends in the word, as the
 * title a new template is given does, so no sentence says it twice.
 */
function theTemplate(title: string): string {
  return /\btemplate$/i.test(title.trim())
    ? `the ${title}`
    : `the ${title} template`;
}

/**
 * When an own design was last edited, as its row says it: "today",
 * "yesterday", or the date. `null` when the row does not say.
 */
export function editedWhen(updatedAt: string | null, now: Date): string | null {
  if (updatedAt === null) return null;
  const at = new Date(updatedAt);
  if (Number.isNaN(at.getTime())) return null;
  const day = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(at);
}

/** A sentence's first word, capitalized. */
function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * What a collection template is, said where people first meet one: the
 * Design card of an entry whose collection has none, and the Pages panel's
 * empty Collection templates group. "post" stands for the collection's own
 * singular name, and "entry" for any collection where none is named.
 */
export const TEMPLATE_INTRO_WORDS = {
  /** The name used where the line names no one collection. */
  anyEntry: "Entry",
  line: (singular: string): string =>
    `Each ${inSentence(singular)} can have its own page on your site, all with one shared design. Design it once, and every ${inSentence(singular)} follows.`,
  /** The picture's three steps: the entry's form, the design, its page. */
  form: (singular: string): string => `${singular} form`,
  sharedDesign: "Shared design",
  itsPage: "Its page",
  /**
   * An example entry's page: at the collection's address where it is known
   * ("/blog/hello"), else with the address left out.
   */
  examplePage: (address: string | null): string =>
    `${address === null ? "/…" : address.replace(/\/+$/, "")}/hello`,
  /** The picture, read aloud as one image. */
  pictureLabel: (singular: string, page: string): string =>
    `${singular} form, then one shared design, then the ${inSentence(singular)}'s page at ${page}`,
} as const;

/** What the Article line calls each part it names. */
const ARTICLE_PART_WORDS: Readonly<Record<ArticlePart, string>> = {
  title: "title",
  image: "image",
  date: "date",
  body: "body",
};

/** Every part, named while the site has not yet said which it connects. */
const EVERY_ARTICLE_PART: readonly ArticlePart[] = [
  "title",
  "image",
  "date",
  "body",
];

/** `words` as one list: "a", "a and b", "a, b and c". */
function listed(words: readonly string[]): string {
  const last = words.at(-1) ?? "";
  return words.length < 2
    ? last
    : `${words.slice(0, -1).join(", ")} and ${last}`;
}

/**
 * What the "Design how each post looks" dialog says: the collection's first
 * template, its address and what it starts from. "post" stands for the
 * collection's own singular name, and "posts" for its plural.
 */
export const TEMPLATE_CREATE_WORDS = {
  title: (singular: string): string =>
    `Design how each ${inSentence(singular)} looks`,
  says: (singular: string): string =>
    `One design for every ${inSentence(singular)}. It starts as a draft, so nothing changes on your site until you publish.`,
  /** The same dialog making a collection's further template. */
  alternateTitle: (plural: string): string =>
    `Another template for ${inSentence(plural)}`,
  alternateSays: (plural: string, fallback: string): string =>
    `${capitalized(inSentence(plural))} pick it in their Design section. ${fallback} stays the default for the rest. It starts as a draft.`,
  name: "Name",
  namePlaceholder: (plural: string): string => `${plural} · Featured`,
  nameSays: (plural: string): string =>
    `What ${inSentence(plural)} pick it by. Each template of ${inSentence(plural)} has its own name.`,
  address: "Address",
  /** Where each entry gets its page, with its own part of the address. */
  pageAt: (singular: string, address: string): string =>
    `Each ${inSentence(singular)} gets a page at ${address.replace(/\/+$/, "")}/<${inSentence(singular)} address>.`,
  /** The part of an entry's address its own value fills. */
  entryPart: (singular: string): string => `/<${inSentence(singular)} address>`,
  setInCode: "Set in code by your developer.",
  // Who may change it, by the permission's name, as every place says it.
  get onlyRouting(): string {
    return TEMPLATE_ROUTING_WORDS.onlyTheyCanChange;
  },
  savedAs: (address: string): string => `Will be saved as ${address}.`,
  leaveEmpty: (plural: string): string =>
    `Leave it empty to set it later. ${capitalized(inSentence(plural))} won't get pages until it's set.`,
  unusable: "Use letters, numbers and hyphens, like /blog.",
  askAdmin: "Ask an admin to set the address",
  askAdminSays: (plural: string): string =>
    `${capitalized(inSentence(plural))} won't get pages until it's set. You can design them now.`,
  checking: "Checking the address…",
  checkFailed: "The address couldn't be checked.",
  retry: "Retry",
  startFrom: "Start from",
  article: "Article",
  /**
   * Article's line: the parts the start connects, as the site's dry run
   * answers them, or every part until it has (`null`). Where it would
   * connect nothing it starts empty, and says so in Blank's words.
   */
  articleSays: (connects: readonly ArticlePart[] | null): string => {
    const parts = connects ?? EVERY_ARTICLE_PART;
    if (parts.length === 0) return TEMPLATE_CREATE_WORDS.blankSays;
    const names = parts.map(part => ARTICLE_PART_WORDS[part]);
    return `${capitalized(listed(names))}, already connected`;
  },
  blank: "Blank",
  blankSays: "An empty canvas. Connect fields as you go.",
  savedDraft: "Saved as a draft.",
  cancel: "Cancel",
  create: "Create and open builder",
  creating: "Creating…",
  /** Offered where the template was made but the builder did not open. */
  open: (template: string): string => `Open ${theTemplate(template)}`,
  failed: "The collection template couldn't be created.",
} as const;

/** One of a collection's templates as the Design card names it. */
export interface PickableTemplate {
  readonly id: string;
  readonly title: string;
  readonly status: "draft" | "published";
  /** Whether it is the collection's default. */
  readonly isDefault: boolean;
}

/**
 * The templates an entry may pick, as the Design card's picker lists them:
 * the default first, then the alternates by name, as the read orders them.
 * None where the collection has no default, which every pick falls back to.
 */
export function pickableTemplates(
  answer: EntryDesignsResponse
): readonly PickableTemplate[] {
  const { template, alternates } = answer.meta;
  if (template === null) return [];
  return [
    { ...template, isDefault: true },
    ...alternates.map(alternate => ({ ...alternate, isDefault: false })),
  ];
}

/**
 * The template the entry picked, else the default: the one the card names,
 * edits and selects in its picker. Null where the collection has no default.
 */
export function pickedTemplateOf(
  answer: EntryDesignsResponse,
  entryId: string
): PickableTemplate | null {
  const listed = pickableTemplates(answer);
  const picked = answer.meta.picks[entryId];
  return (
    listed.find(template => !template.isDefault && template.id === picked) ??
    listed[0] ??
    null
  );
}

/** The words every surface of an own design says, in one place. */
export const OWN_DESIGN_WORDS = {
  pill: "Own design",
  pillUnpublished: "Own design · not published",
  /** What the unpublished pill explains, said as its tooltip and to a reader. */
  unpublishedExplained: (template: string | null): string =>
    template === null
      ? "Not published yet: visitors don't see it"
      : `Not published yet: visitors see ${theTemplate(template)}`,
  /**
   * The picker's name for a reader: which of the collection's templates
   * draws the entry, named as the plugin names a collection's template.
   */
  pickLabel: "Collection template",
  /** The default's option in the picker, first: "Jobs (default)". */
  defaultOption: (template: string): string => `${template} (default)`,
  pickedToast: (template: string): string => `Now shown with ${template}`,
  pickFailed: "The template couldn't be changed.",
  /**
   * Said under the line while the picked template is not published: the
   * site draws the entry with the default until it is.
   */
  pickedUnpublished: (picked: string, fallback: string): string =>
    `${picked} isn't published yet. Visitors see ${theTemplate(fallback)} until it is.`,
  /** The Pages panel's offer of a further template for a collection. */
  anotherTemplate: (plural: string): string =>
    `Another template for ${inSentence(plural)}…`,
  /** The offer on an own design's card to turn it into a named template. */
  makeTemplate: "Make it a template",
  makeTemplateSays: (singular: string, plural: string): string =>
    `Turn this design into a template other ${inSentence(plural)} can pick. This ${inSentence(singular)} keeps using it.`,
  makeTitle: "Make this design a template?",
  makeSays: (singular: string, plural: string): string =>
    `It becomes one of the templates ${inSentence(plural)} can pick, under the name below. This ${inSentence(singular)} uses it and looks the same on the site. Changes to it then reach every ${inSentence(singular)} that picks it.`,
  makeName: "Name",
  makeConfirm: "Make it a template",
  making: "Making it a template…",
  makeJudging: "Checking whether it can be made a template…",
  makeJudgeFailed: "Whether it can be made a template couldn't be checked.",
  makeRefused: "This can't be made a template.",
  makeFailed: "The design couldn't be made a template.",
  madeToast: (template: string): string => `${template} is now a template`,
  cancel: "Cancel",
  /**
   * What the Design card's line starts with, before the name of the
   * collection's template: "Shown with: Blog post".
   */
  shownWith: "Shown with:",
  /** The card's way to the collection's template, in the builder. */
  editTemplate: "Edit template",
  /**
   * Said under the card's line, and in place of what visitors see of an own
   * design, while the collection has no address: no entry is a page yet,
   * whatever its design.
   */
  noAddress: (plural: string): string =>
    `The design is ready, but no ${inSentence(plural)} are shown as pages yet: they have no address.`,
  setAddress: "Set the address",
  /** Said instead of "Set the address" to someone who may not set it. */
  get whoSetsAddress(): string {
    return TEMPLATE_ROUTING_WORDS.theyCanSetTheAddress;
  },
  preview: "Preview",
  /** The entry's own page on the site, opened from the card's line. */
  viewPage: "View page",
  /** Said where "View page" is pressed and the entry has no page now. */
  pageGone: (singular: string): string =>
    `This ${inSentence(singular)} has no page on the site now.`,
  /**
   * Said where "View page" is pressed and the site could not be asked: the
   * page may well be there, so nothing is said about whether it is.
   */
  pageUnchecked: (singular: string): string =>
    `The address of this ${inSentence(singular)}'s page couldn't be checked. Try again.`,
  /** The Design card's ⋯ menu, holding the offer of an own design, named for a screen reader. */
  moreActions: "More design actions",
  openTemplate: (template: string): string => `Open ${theTemplate(template)}`,
  edit: "Edit design",
  remove: "Remove own design…",
  unpublishedWarning: (template: string | null): string =>
    template === null
      ? "Visitors don't see this design until you publish it."
      : `Visitors still see ${theTemplate(template)} until you publish this design.`,
  publishedSays: (singular: string, template: string | null): string =>
    template === null
      ? `Visitors see this ${inSentence(singular)}'s own design.`
      : `Visitors see this ${inSentence(singular)}'s own design. Changes to ${theTemplate(template)} don't reach it.`,
  goesWithEntry: (singular: string): string =>
    `Deleting this ${inSentence(singular)} deletes its own design too.`,
  /** The Design card's heading while no published template draws the entry. */
  noDesignHeading: "Design: none yet",
  /** The Design card's pill beside a collection template not published yet. */
  draft: "Draft",
  /** What a collection template not published yet means for its entries. */
  followOncePublished: (plural: string): string =>
    `${capitalized(inSentence(plural))} follow it once it's published.`,
  /** The Design card's heading while the site's own page shows the entry. */
  servedBySiteHeading: "Design: your site's own page",
  servedBySite: (plural: string): string =>
    `${plural} are shown on the site by its own page, not by a template.`,
  servedAt: (singular: string): string => `This ${inSentence(singular)} is at`,
  /**
   * The offer of a collection's first template, on the Design card and in
   * the Pages panel: what it is for, said as the thing an author wants.
   */
  designEach: (singular: string): string =>
    `Design how each ${inSentence(singular)} looks`,
  removeTitle: (singular: string): string =>
    `Remove this ${inSentence(singular)}'s own design?`,
  removeSays: (
    title: string,
    template: string | null,
    plural: string
  ): string =>
    template === null
      ? `"${title}" won't be shown as a page until ${plural} have a published template. The own design and its history are deleted.`
      : `"${title}" will be shown with ${theTemplate(template)} again. The own design and its history are deleted.`,
  keep: "Keep it",
  removeConfirm: "Remove own design",
  removing: "Removing…",
  /** Said while the removal's dry run is out. */
  removeJudging: "Checking whether it can be removed…",
  removeJudgeFailed: "Whether it can be removed couldn't be checked.",
  removeRefused: "This can't be removed.",
  removeFailed: "The own design couldn't be removed.",
  removedToast: (template: string | null): string =>
    template === null
      ? "Own design removed"
      : `Own design removed · shown with ${template} again`,
  loadFailed: "This design couldn't be loaded.",
  retry: "Retry",
  someHave: (count: number, singular: string, plural: string): string =>
    count === 1
      ? `1 ${inSentence(singular)} has its own design`
      : `${String(count)} ${inSentence(plural)} have their own design`,
  /**
   * The count where the read says the list may not be the whole: cut at its
   * bound, or stopped before it looked at every own design.
   */
  someHaveOrMore: (count: number, plural: string): string =>
    count === 0
      ? `Some ${inSentence(plural)} may have their own design`
      : `${String(count)} or more ${inSentence(plural)} have their own design`,
  notAllListed: "More may exist that aren't listed here.",
  noneHave: (singular: string): string =>
    `No ${inSentence(singular)} has its own design.`,
  noneHaveMore: (singular: string): string =>
    `Every ${inSentence(singular)} is shown with this template.`,
  noneHaveUnpublished: (plural: string): string =>
    `This template isn't published, so ${inSentence(plural)} aren't shown as pages until it is.`,
  copiedSays:
    "They were copied from this template and are edited on their own. Changes here don't reach them.",
  rowPublished: (edited: string | null): string =>
    edited === null ? "Published" : `Published · edited ${edited}`,
  rowUnpublished: "Not published · visitors see this template",
  rowUnpublishedNoTemplate: "Not published · not shown as a page",
  open: "Open",
} as const;
