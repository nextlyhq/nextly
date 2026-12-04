"use client";

/**
 * The Forms list's "Pages" column: how many pages each form is on, "—" for
 * none (and on a site without the page builder, where the column still
 * shows), "at least N" while the page builder is still counting the site's
 * older pages, and "+ header & footer" where a set places it, never folded
 * into the page count. Every row's count is asked for in one read: the cells a page
 * of the list draws together are gathered into a single request.
 *
 * @module admin/components/placements/FormPagesCell
 */
import { useQuery } from "@tanstack/react-query";
import type { JSX } from "react";

import { FORM_PLACEMENTS_KEY, setsPhrase } from "./form-placements";

const COUNTS_ROUTE =
  "/admin/api/plugins/@nextlyhq/plugin-form-builder/form-placements";

/** One form's count, as the route answers it; `null` where the site cannot say. */
type Count = { count: number; layouts: number; complete: boolean } | null;

/** The ids asked for since the last read went out, with who waits on each. */
let waiting = new Map<string, Array<(count: Count) => void>>();

/** Send one read for every id asked for so far, and answer each. */
async function flush(): Promise<void> {
  const batch = waiting;
  waiting = new Map();
  const ids = [...batch.keys()];
  let counts: Record<string, Count> = {};
  try {
    const response = await fetch(
      `${COUNTS_ROUTE}?ids=${ids.map(encodeURIComponent).join(",")}`,
      { credentials: "include" }
    );
    const body = response.ok
      ? ((await response.json()) as {
          available?: boolean;
          counts?: Record<string, Count>;
        })
      : {};
    if (body.available === true && body.counts) counts = body.counts;
  } catch {
    // A failed read says nothing, as a site without the page builder does.
  }
  for (const [id, resolvers] of batch) {
    for (const resolve of resolvers) resolve(counts[id] ?? null);
  }
}

/** One form's count, read together with every other row's asked this tick. */
function countOf(id: string): Promise<Count> {
  return new Promise(resolve => {
    if (waiting.size === 0) setTimeout(() => void flush(), 0);
    waiting.set(id, [...(waiting.get(id) ?? []), resolve]);
  });
}

/** What a declared column's cell receives: the row as the list read it. */
export interface FormPagesCellProps {
  readonly row: Readonly<Record<string, unknown>>;
}

/**
 * How many pages a form is on, as the column says it: "—" for none, and on
 * a site that cannot say (no page builder), where the column, declared with
 * the plugin, still shows.
 */
export function pagesCellText(count: Count): string {
  if (count === null) return "—";
  const sets = count.layouts > 0 ? setsPhrase(count.layouts) : "";
  // None found while still counting is a floor, not none.
  if (count.count === 0 && count.complete) return sets === "" ? "—" : sets;
  const pages = count.complete
    ? String(count.count)
    : `at least ${count.count}`;
  return sets === "" ? pages : `${pages} + ${sets}`;
}

export function FormPagesCell({ row }: FormPagesCellProps): JSX.Element | null {
  const id =
    typeof row.id === "string" || typeof row.id === "number"
      ? String(row.id)
      : "";
  const query = useQuery({
    queryKey: [...FORM_PLACEMENTS_KEY, "count", id],
    queryFn: () => countOf(id),
    enabled: id !== "",
    retry: false,
    // Read again whenever the list opens, as the editor's read is.
    refetchOnMount: "always",
  });
  // Nothing while the count is on its way.
  if (query.data === undefined) return null;
  return (
    <span className="tabular-nums text-muted-foreground">
      {pagesCellText(query.data)}
    </span>
  );
}
