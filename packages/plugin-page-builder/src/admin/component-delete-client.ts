"use client";

/**
 * The delete dialog's side of the Delete component routes
 * (`component-delete/contract.ts`), and the reading of their answers that
 * every face of the dialog shares.
 *
 * Two calls: a dry run, which writes nothing and says where the component is
 * used, and a step, which starts the caller's delete or carries it on by one
 * bounded step. The dialog calls the step again while the answer says the
 * delete is still checking, so it is the dialog staying open that runs the
 * delete.
 *
 * @module admin/component-delete-client
 */
import {
  isApiError,
  validationIssues,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";

// The CONTRACT, not the route: the route reaches the store through
// server-only modules.
import {
  COMPONENT_DELETE_ROUTE_PATH,
  DELETE_BUSY_REASON,
  type ComponentDeleteResult,
  type DocumentList,
  type LeftDocument,
  type NamedDocument,
  type PageReach,
} from "../component-delete/contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";

import { refusalMessage } from "./save-pattern-client";

/** The canonical mutation envelope the routes answer with. */
interface Envelope {
  readonly message: string;
  readonly item: ComponentDeleteResult;
}

/** What one call came to. */
export type DeleteCall =
  | { readonly kind: "answer"; readonly result: ComponentDeleteResult }
  /** Someone else's delete is open: the route's own busy refusal (409). */
  | { readonly kind: "busy"; readonly message: string }
  /** The caller may not delete this component (403). */
  | { readonly kind: "forbidden" }
  | { readonly kind: "failed"; readonly message: string };

/** The route's address for one component. */
function pathOf(componentId: string): string {
  return COMPONENT_DELETE_ROUTE_PATH.replace(
    ":id",
    encodeURIComponent(componentId)
  );
}

/** Said when a refusal carries no words of its own. */
const UNEXPLAINED = "The component could not be deleted. Try again.";

/** Said when the dry run could not be read. */
const UNCHECKED = "Where the component is used could not be checked.";

/** One call: a slice of the dry run, or one step of the delete. */
async function call(
  componentId: string,
  body: object,
  unexplained: string
): Promise<DeleteCall> {
  try {
    const answer = await writePluginRoute<Envelope>({
      plugin: PAGE_BUILDER_PLUGIN_NAME,
      path: pathOf(componentId),
      // `{}` starts or steps the delete; the route refuses any key but
      // `dryRun` and `after`, so a typo can never start one.
      body,
    });
    if (answer?.item === undefined) {
      return { kind: "failed", message: unexplained };
    }
    return { kind: "answer", result: answer.item };
  } catch (error) {
    if (isApiError(error) && error.status === 403) return { kind: "forbidden" };
    const message =
      error instanceof Error ? refusalMessage(error, unexplained) : unexplained;
    // Only the route's busy refusal is someone else's delete, told by the
    // code its one issue carries (`DELETE_BUSY_REASON`). Any other conflict,
    // such as the component's own delete refusing, is a failure to retry, in
    // its own words.
    if (
      isApiError(error) &&
      error.status === 409 &&
      validationIssues(error)[0]?.code === DELETE_BUSY_REASON
    ) {
      return { kind: "busy", message };
    }
    return { kind: "failed", message };
  }
}

/**
 * One slice of what deleting would do, changing nothing: the first slice, or
 * the one starting at `after`, the cursor the last slice answered.
 */
export function checkComponentDelete(
  componentId: string,
  after: string | null
): Promise<DeleteCall> {
  return call(
    componentId,
    after === null ? { dryRun: true } : { dryRun: true, after },
    UNCHECKED
  );
}

/** Start the caller's delete, or carry it on by one step. */
export function stepComponentDelete(componentId: string): Promise<DeleteCall> {
  return call(componentId, {}, UNEXPLAINED);
}

/** Whether an answer says the delete is still under way. */
export function underWay(result: ComponentDeleteResult): boolean {
  return result.status === "preflight";
}

/**
 * The dry run's slices, added up. Each slice answers only its own documents,
 * so the dialog's account of where the component is used is the sum of the
 * slices read so far, and whole once a slice says it reached the last
 * document.
 */
export interface DeleteTally {
  /** The documents that use it. */
  readonly using: DocumentList;
  readonly layouts: DocumentList;
  /** The documents that stop it otherwise, as each slice listed them. */
  readonly left: readonly LeftDocument[];
  /** How many more stop it than the slices listed. */
  readonly leftMore: number;
  /** How many pages it reaches, from the slice that counted them. */
  readonly pages?: PageReach;
  /** Whether every document has been read. */
  readonly complete: boolean;
}

const NO_DOCUMENTS: DocumentList = { named: [], unreadable: 0, more: 0 };

/** Nothing read yet. */
export const EMPTY_TALLY: DeleteTally = {
  using: NO_DOCUMENTS,
  layouts: NO_DOCUMENTS,
  left: [],
  leftMore: 0,
  complete: false,
};

/** A named document's identity, so one counted twice is listed once. */
function keyOf(document: NamedDocument): string {
  return JSON.stringify([document.kind, document.slug, document.id ?? null]);
}

/** Two slices' lists as one. */
function joined(a: DocumentList, b: DocumentList | undefined): DocumentList {
  if (b === undefined) return a;
  const seen = new Set(a.named.map(keyOf));
  return {
    named: [
      ...a.named,
      ...b.named.filter(document => !seen.has(keyOf(document))),
    ],
    unreadable: a.unreadable + b.unreadable,
    more: a.more + b.more,
  };
}

/** The tally with one more slice's answer added. */
export function addSlice(
  tally: DeleteTally,
  result: ComponentDeleteResult
): DeleteTally {
  const plan = result.plan;
  const pages = tally.pages ?? result.pages;
  return {
    using: joined(tally.using, plan?.using),
    layouts: joined(tally.layouts, result.layouts),
    left: [...tally.left, ...(result.left ?? [])],
    leftMore: tally.leftMore + (result.leftMore ?? 0),
    ...(pages === undefined ? {} : { pages }),
    // A dry run that answers no plan has nothing more to read.
    complete: plan === undefined || plan.complete,
  };
}

/**
 * Whether what was read so far stops the delete other than by a use: reading
 * more cannot undo it.
 */
export function tallyRefuses(tally: DeleteTally): boolean {
  return (
    tally.left.length > 0 ||
    tally.leftMore > 0 ||
    documentCount(tally.layouts) > 0
  );
}

/** How many documents use it, as read so far. */
export function tallyUses(tally: DeleteTally): number {
  return documentCount(tally.using);
}

/** How many documents a list stands for: named, unreadable and beyond it. */
export function documentCount(list: DocumentList | undefined): number {
  if (list === undefined) return 0;
  return list.named.length + list.unreadable + list.more;
}

/** Where a named document opens in the admin. */
export function documentHref(document: NamedDocument): string {
  const slug = encodeURIComponent(document.slug);
  if (document.kind === "single") return `/admin/singles/${slug}`;
  return `/admin/collections/${slug}/${encodeURIComponent(document.id ?? "")}`;
}

/** A document's title as shown, never blank. */
export function documentTitle(document: NamedDocument): string {
  const title = document.title.trim();
  if (title !== "") return title;
  return document.kind === "single" ? document.slug : "Untitled";
}
