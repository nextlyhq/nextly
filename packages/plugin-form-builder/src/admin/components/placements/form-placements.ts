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
}

/** Where a form is placed, as the route answers it. */
export interface FormPlacements {
  pages: PlacedPage[];
  /** Pages placing it that are not named: ones the person may not open. */
  hidden: number;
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
    hidden: typeof body.hidden === "number" ? body.hidden : 0,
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
  });
  return query.data ?? undefined;
}

/** How many pages place a form, named and not. */
export function placementCount(placements: FormPlacements): number {
  return placements.pages.length + placements.hidden;
}

/** "2 pages", "1 page", "at least 2 pages". */
export function pagesPhrase(count: number, complete: boolean): string {
  const pages = count === 1 ? "1 page" : `${count} pages`;
  return complete ? pages : `at least ${pages}`;
}

/** How many pages a sentence names before "and N more". */
const MOST_NAMED = 5;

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
  const last = titles.pop() ?? "";
  return titles.length === 0 ? last : `${titles.join(", ")} and ${last}`;
}

/** The sentence a question opens with: where the form is, by name. */
export function whereItIs(placements: FormPlacements): string {
  const count = pagesPhrase(placementCount(placements), placements.complete);
  const names = namedPages(placements);
  return names === ""
    ? `This form is on ${count}.`
    : `This form is on ${count}: ${names}.`;
}
