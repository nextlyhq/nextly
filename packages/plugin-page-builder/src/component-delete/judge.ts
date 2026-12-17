/**
 * The check a component delete makes, over one slice of the site's
 * documents: where the component is used. Writing nothing.
 *
 * A component is deleted only while nothing uses it, so every use stops the
 * delete, with the documents named:
 *
 * - a document holding a copy of it, in its live row or in unpublished
 *   changes, as the host walk reads every document as stored: a page, a
 *   Single, another component, a section. A copy the walk could not have
 *   turned into plain blocks (a locked area, a repeater, a pending draft) is
 *   a copy all the same;
 * - a page that chose it as its own header or footer, read from the stored
 *   pages, drafts and unpublished components included, on the first slice;
 * - the site using it as its default header or footer, or a Layout naming
 *   it, as the walk reports them.
 *
 * Doubt counts as use: a document the walk could not read to the end, or a
 * read of the pages' parts that stopped before the last page, stops the
 * delete too, saying so.
 *
 * @module component-delete/judge
 */
import {
  documentKeyOf,
  type HostAddress,
  type LeftHost,
} from "../host-rewrite/contract";
import type {
  ComponentDeleteRewriteService,
  PlanSlice,
  RewriteCaller,
} from "../host-rewrite/service";
import type { UsageCount } from "../usage-count";

import type {
  DeletePlan,
  DocumentList,
  LeftDocument,
  LeftDocumentReason,
  PageReach,
} from "./contract";
import { MOST_NAMED, namedDocuments, type NamingDeps } from "./hosts";
import { leftWords } from "./words";

/** How many documents one step judges at most. */
const STEP_DOCUMENTS = 25;

/** How long one step judges for at most. */
const STEP_MS = 8000;

/** The pages that chose a component as their own header or footer. */
export interface PartPages {
  /** Their ids, in the pages collection. */
  readonly ids: readonly string[];
  /** False when the read stopped before the last page. */
  readonly complete: boolean;
}

/** What judging needs. */
export interface JudgeDeps extends NamingDeps {
  readonly componentId: string;
  readonly caller: RewriteCaller;
  readonly rewrite: Pick<ComponentDeleteRewriteService, "plan">;
  readonly now: () => Date;
  /**
   * The pages naming the component as their own header or footer; absent
   * where the host keeps no pages of the Page Builder's.
   */
  readonly partPages?: () => Promise<PartPages>;
  /** The collection those pages live in, which their ids are keyed under. */
  readonly pagesCollection?: string;
  /**
   * How many pages the component reaches, as the component lists count it;
   * absent where the host does not count it.
   */
  readonly pageReach?: () => Promise<UsageCount>;
}

/** What the check found, over one slice. */
export interface Judged {
  readonly plan: DeletePlan;
  /** How many pages it reaches, on the first slice where it is counted. */
  readonly pages?: PageReach;
  readonly layouts?: DocumentList;
  /** What stops it other than a use: the site's default, or doubt. */
  readonly left: readonly LeftDocument[];
  /** How many more documents stop it than `left` lists. */
  readonly leftMore: number;
  /** Whether anything found stops the delete. */
  readonly blocked: boolean;
}

/** Judge one slice of the documents, after `after`, writing nothing. */
export async function judge(
  deps: JudgeDeps,
  after: string | null
): Promise<Judged> {
  const first = after === null;
  const [slice, parts, reach] = await Promise.all([
    deps.rewrite.plan({
      componentId: deps.componentId,
      caller: deps.caller,
      after,
      maxDocuments: STEP_DOCUMENTS,
      deadline: new Date(deps.now().getTime() + STEP_MS),
    }),
    first ? readParts(deps) : Promise.resolve(NO_PARTS),
    first && deps.pageReach !== undefined
      ? deps.pageReach()
      : Promise.resolve(undefined),
  ]);
  const found = sorted(slice);
  const using = [...new Set([...found.using, ...parts.keys])];
  const stopping = [...found.stopping, ...parts.stopping];
  return {
    plan: {
      complete: slice.complete,
      next: slice.next,
      using: await namedDocuments(deps, using),
    },
    ...(reach === undefined
      ? {}
      : { pages: { count: reach.documents, complete: reach.complete } }),
    ...(found.layouts.length === 0
      ? {}
      : { layouts: await namedDocuments(deps, found.layouts) }),
    left: await leftDocumentsOf(deps, stopping.slice(0, MOST_NAMED)),
    leftMore: Math.max(0, stopping.length - MOST_NAMED),
    blocked:
      using.length > 0 || stopping.length > 0 || found.layouts.length > 0,
  };
}

/** What a slice's hosts come to, by document, once each. */
interface Sorted {
  /** Documents holding a copy. */
  readonly using: string[];
  /** Layouts naming it. */
  readonly layouts: string[];
  /** Documents that stop it for another reason, with why. */
  readonly stopping: { key: string; reason: LeftDocumentReason }[];
}

/**
 * The walk's hosts, sorted by what each means for a delete. Every host the
 * walk would have converted, or left for any reason but these three, holds a
 * copy; a host it could not read, a Layout and the site's settings are told
 * apart.
 */
function sorted(slice: PlanSlice): Sorted {
  const using = new Set<string>(keysOf(slice.report.rewritten));
  const layouts = new Set<string>();
  const stopping = new Map<string, LeftDocumentReason>();
  for (const left of slice.report.left) {
    const key = documentKeyOf(left.host);
    const reason = stopReasonOf(left);
    if (left.reason === "layout") layouts.add(key);
    else if (reason === null) using.add(key);
    else if (!stopping.has(key)) stopping.set(key, reason);
  }
  return {
    using: [...using],
    layouts: [...layouts],
    stopping: [...stopping].map(([key, reason]) => ({ key, reason })),
  };
}

/** The reason a left host stops the delete other than as a use; null for a use. */
function stopReasonOf(left: LeftHost): LeftDocumentReason | null {
  if (left.reason === "unreadable") return "unreadable";
  if (left.reason === "site-default") return "site-default";
  return null;
}

/** The pages' own parts, as document keys, and doubt where the read stopped. */
interface Parts {
  readonly keys: readonly string[];
  readonly stopping: readonly { key: string; reason: LeftDocumentReason }[];
}

const NO_PARTS: Parts = { keys: [], stopping: [] };

/** Read which pages chose the component for a part, as document keys. */
async function readParts(deps: JudgeDeps): Promise<Parts> {
  const pages = deps.pagesCollection;
  if (deps.partPages === undefined || pages === undefined) return NO_PARTS;
  const read = await deps.partPages();
  const keyOf = (id: string) =>
    documentKeyOf({ kind: "collection", slug: pages, id });
  return {
    keys: read.ids.map(keyOf),
    // The pages past where the read stopped can't be told: the collection
    // itself is named, unaddressed, as a document that couldn't be read.
    stopping: read.complete ? [] : [{ key: keyOf(""), reason: "unreadable" }],
  };
}

/** The documents the hosts belong to, once each, in the order found. */
function keysOf(hosts: readonly HostAddress[]): string[] {
  return [...new Set(hosts.map(host => documentKeyOf(host)))];
}

/** Documents that stop the delete, named where the person may read them. */
async function leftDocumentsOf(
  deps: NamingDeps,
  found: readonly {
    readonly key: string;
    readonly reason: LeftDocumentReason;
  }[]
): Promise<LeftDocument[]> {
  const named = await namedDocuments(
    deps,
    found.map(entry => entry.key)
  );
  const byKey = new Map(
    named.named.map(document => [documentKeyOf(document), document] as const)
  );
  return found.map(entry => ({
    document: byKey.get(entry.key) ?? null,
    reason: entry.reason,
    words: leftWords(entry.reason),
  }));
}
