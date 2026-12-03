"use client";

/**
 * Where a form is placed on the site, as the Forms admin reads and says it:
 * "Used on 2 pages" in the editor's bar, the pages named before Delete and
 * Unpublish, and the count in the Forms list. Read from the plugin's routes,
 * which ask the page builder; without it they answer "not available", and
 * nothing is said.
 *
 * @module admin/components/placements/form-placements
 */
import { useQuery } from "@tanstack/react-query";

const PLUGIN_API = "/admin/api/plugins/@nextlyhq/plugin-form-builder";

/** One page a form is on, as the person may read it. */
export interface PlacedPage {
  collection: string;
  id: string | null;
  title: string;
  published: boolean;
  /** Set for a Single: `collection` is its slug, and it has no id. */
  single?: true;
}

/**
 * A header & footer set placing the form through a component: every page
 * the set wraps shows it.
 */
export interface PlacedSet {
  collection: string;
  id: string;
  title: string;
  /** Whether its published version places the form. */
  published: boolean;
  /** Set when it is the site's default. */
  siteDefault?: true;
  /** Where the set is edited, as the page builder answers it. */
  editHref: string;
}

/** Where a form is placed, as the route answers it. */
export interface FormPlacements {
  pages: PlacedPage[];
  /** The sets placing it, kept apart from the pages: a set is not a page. */
  layouts: PlacedSet[];
  /** Pages placing it that are not named: ones the person may not open. */
  hidden: number;
  /** Sets placing it that are not named. */
  hiddenLayouts: number;
  /** False while the count is a floor: "at least". */
  complete: boolean;
}

/** Where every form's placements are cached; a save or delete invalidates it. */
export const FORM_PLACEMENTS_KEY = [
  "plugin-form-builder",
  "form-placements",
] as const;

/** Reads one form's placements; `null` where the site cannot say. */
async function readPlacements(formId: string): Promise<FormPlacements | null> {
  const response = await fetch(
    `${PLUGIN_API}/forms/${encodeURIComponent(formId)}/placements`,
    { credentials: "include" }
  );
  if (!response.ok) throw new Error(`placements ${response.status}`);
  const body = (await response.json()) as Partial<FormPlacements> & {
    available?: boolean;
  };
  if (body.available !== true) return null;
  return {
    pages: Array.isArray(body.pages) ? body.pages : [],
    layouts: Array.isArray(body.layouts) ? body.layouts : [],
    hidden: typeof body.hidden === "number" ? body.hidden : 0,
    hiddenLayouts:
      typeof body.hiddenLayouts === "number" ? body.hiddenLayouts : 0,
    complete: body.complete !== false,
  };
}

/**
 * One saved form's placements: `undefined` while they load, and for a form
 * not saved yet, a failed read, or a site without the page builder.
 */
export function useFormPlacements(
  formId: string | undefined
): FormPlacements | undefined {
  const query = useQuery({
    queryKey: [...FORM_PLACEMENTS_KEY, formId],
    queryFn: () => readPlacements(formId ?? ""),
    enabled: formId !== undefined && formId !== "",
    retry: false,
    // Read again whenever the editor opens: a page or set edited elsewhere
    // since the last read changes the answer, and nothing else tells this.
    refetchOnMount: "always",
  });
  return query.data ?? undefined;
}

/** How many pages place a form, named and not. */
function placementCount(placements: FormPlacements): number {
  return placements.pages.length + placements.hidden;
}

/** How many header & footer sets place a form, named and not. */
export function setCount(placements: FormPlacements): number {
  return placements.layouts.length + placements.hiddenLayouts;
}

/** Whether the form is anywhere at all: on a page, or in a set. */
export function isPlaced(placements: FormPlacements): boolean {
  return placementCount(placements) + setCount(placements) > 0;
}

/** "header & footer", "2 headers & footers". */
export function setsPhrase(count: number): string {
  return count === 1 ? "header & footer" : `${count} headers & footers`;
}

/**
 * The bar's words where the full ones don't fit beside Save: "On 2 pages +1",
 * "On 2+ pages", "In header & footer".
 */
export function compactUsedOnLabel(placements: FormPlacements): string {
  const pages = placementCount(placements);
  const sets = setCount(placements);
  if (pages === 0) {
    return sets === 1 ? "In header & footer" : `In ${sets} headers & footers`;
  }
  const noun = pages === 1 ? "page" : "pages";
  const count = placements.complete ? `${pages}` : `${pages}+`;
  const on = `On ${count} ${noun}`;
  return sets === 0 ? on : `${on} +${sets}`;
}

/** The editor bar's words: "Used on 2 pages + header & footer". */
export function usedOnLabel(placements: FormPlacements): string {
  const pages = placementCount(placements);
  const sets = setCount(placements);
  if (pages === 0) {
    return sets === 1
      ? "Used in the header & footer"
      : `Used in ${setsPhrase(sets)}`;
  }
  const used = `Used on ${pagesPhrase(pages, placements.complete)}`;
  return sets === 0 ? used : `${used} + ${setsPhrase(sets)}`;
}

/** "2 pages", "1 page", "at least 2 pages". */
function pagesPhrase(count: number, complete: boolean): string {
  const pages = count === 1 ? "1 page" : `${count} pages`;
  return complete ? pages : `at least ${pages}`;
}

/** How many pages a sentence names before "and N more". */
const MOST_NAMED = 5;

/** `items` as a sentence lists them: "A", "A and B", "A, B and C". */
function listed(items: string[]): string {
  const last = items.pop() ?? "";
  return items.length === 0 ? last : `${items.join(", ")} and ${last}`;
}

/**
 * The pages a form is on, as a sentence names them: up to five by title,
 * then "and N more", the ones the person may not open among them; "" when
 * none can be named.
 */
function namedPages(placements: FormPlacements): string {
  const titles = placements.pages
    .slice(0, MOST_NAMED)
    .map(page => `“${page.title}”`);
  if (titles.length === 0) return "";
  const more = placementCount(placements) - titles.length;
  if (more > 0) return `${titles.join(", ")} and ${more} more`;
  return listed(titles);
}

/** "the header & footer “Main” (the site default)", and the rest by name. */
function namedSets(placements: FormPlacements): string {
  const names = placements.layouts.map(set => {
    const notes = [
      ...(set.siteDefault === true ? ["the site default"] : []),
      ...(set.published ? [] : ["draft"]),
    ];
    return notes.length === 0
      ? `“${set.title}”`
      : `“${set.title}” (${notes.join(", ")})`;
  });
  if (placements.hiddenLayouts > 0) {
    names.push(`${placements.hiddenLayouts} more you can't open`);
  }
  const sets = setCount(placements);
  return `the ${sets === 1 ? "header & footer" : "headers & footers"} ${listed(names)}`;
}

/** Where the form is on pages: "on 2 pages: “A” and “B”", or "" for none. */
function onPages(placements: FormPlacements, followed: boolean): string {
  const pages = placementCount(placements);
  if (pages === 0) return "";
  const count = pagesPhrase(pages, placements.complete);
  const names = namedPages(placements);
  if (names === "") return `on ${count}`;
  // Followed by the sets, the names sit between commas instead of after a colon.
  return followed ? `on ${count}, ${names},` : `on ${count}: ${names}`;
}

/** The sentence a question opens with: where the form is, by name. */
export function whereItIs(placements: FormPlacements): string {
  const sets = setCount(placements) > 0;
  const pages = onPages(placements, sets);
  if (!sets) return `This form is ${pages}.`;
  const where = `in ${namedSets(placements)}`;
  const sentence =
    pages === ""
      ? `This form is ${where}.`
      : `This form is ${pages} and ${where}.`;
  // A published default wraps every page that follows it.
  const everywhere = placements.layouts.some(
    set => set.siteDefault === true && set.published
  );
  return everywhere
    ? `${sentence} Every page that follows the site default shows it.`
    : sentence;
}
