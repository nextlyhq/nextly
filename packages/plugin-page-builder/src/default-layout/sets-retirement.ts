/**
 * Once the header & footer sets are carried over, they are no longer
 * offered: the `layouts` collection answers no person or API key, takes no
 * write, and a page's set field and "No header or footer" switch are neither
 * read nor written.
 *
 * ## Storage that no screen or API offers
 *
 * The collection and the page's two fields stay declared: removing them would
 * have the app's next migration drop their table and columns, and that
 * migration runs before the carry-over (which is code, run once the site
 * serves) could read them. Declared, they are storage only, and empty once
 * the carry-over has run (`carry-over`). A later release that no longer
 * declares them takes the table and columns away.
 *
 * ## What each refusal covers
 *
 * - **The collection.** Every write, and every read made for a person or an
 *   API key (the admin's screens, REST, a Direct API call given a user), is
 *   answered "not found". A read with no user, which only server code makes,
 *   answers the empty store, so a reader the plugin has not retired yet finds
 *   no set rather than failing, and so does a plugin read made as a person
 *   that says it is the plugin's own (`SETS_READ_CONTEXT`). The carry-over's
 *   own reads and writes pass.
 * - **A page's write.** `layout` is cleared, and the switch turns into None for
 *   each part the write does not choose itself, by the rule the carry-over
 *   used (a version restored from before the carry-over, or an old client,
 *   keeps meaning what it meant).
 * - **A page's read** made for a person or an API key: the two fields are
 *   left out. Server code's own reads, the published route's among them, see
 *   what is stored, so a page an archive put back on a set draws by it in
 *   every process until the carry-over has run again.
 *
 * Every refusal waits for this process to have seen the carry-over done
 * (`SetsRetirementState`): until then the sets are offered and every page
 * draws by them, which is how a carry-over that did not finish leaves the
 * site.
 *
 * @module default-layout/sets-retirement
 */
import { layoutRelationId } from "@nextlyhq/blocks-engine";
import { NextlyError, type BeforeOperationHandler } from "@nextlyhq/plugin-sdk";

import { LAYOUT_REMOVAL_CONTEXT_KEY } from "../layout-removal/layout-removal-guard";
import { workingCopyOf } from "../layout-removal/page-reference-guard";

import {
  SETS_CARRY_OVER_CONTEXT_KEY,
  type SetsRetirementState,
} from "./carry-over";
import type { CarriedParts } from "./carry-over-rule";
import { PAGE_PART_NONE_FIELDS } from "./part-fields";

/**
 * The context key a plugin read of the sets carries where it reads as a
 * person (the editor's choices read): admitted after the retirement, so it
 * answers the empty store rather than "not found". Reads only.
 */
const SETS_READ_CONTEXT_KEY = "pageBuilder.setsRead";

/** The context a plugin's own read of the sets carries. */
export const SETS_READ_CONTEXT: Readonly<Record<string, true>> = {
  [SETS_READ_CONTEXT_KEY]: true,
};

/** What a write naming a set inside a batch is told. */
const SET_RETIRED_MESSAGE =
  "A page no longer names a header & footer. Choose its header and its footer instead.";

/** The page fields the sets were chosen with, retired with them. */
const RETIRED_PAGE_FIELDS = ["layout", "noHeaderFooter"] as const;

/** The plugin context this needs, named structurally. */
interface RetirementContext {
  hooks: {
    on(
      type: string,
      collection: string,
      handler: (context: unknown) => unknown
    ): void;
    onBeforeOperation(
      collection: string,
      handler: BeforeOperationHandler
    ): void;
  };
}

/** The parts of a hook context the refusals read. */
interface HookParts {
  data?: unknown;
  req?: { nextly?: unknown };
  /** The caller's own transaction, when the write runs inside one. */
  executor?: unknown;
  /** The page as stored before an update. */
  originalData?: unknown;
  context?: Record<string, unknown>;
  /** Who the operation is for: absent for server code's own. */
  user?: unknown;
}

/** Whether a call is the carry-over's own. */
function isCarryOver(context: Record<string, unknown> | undefined): boolean {
  return context?.[SETS_CARRY_OVER_CONTEXT_KEY] === true;
}

/** The answer every refused call gets: the collection is not there. */
function setsGone(collection: string): NextlyError {
  return NextlyError.notFound({
    logContext: { reason: "header-footer-sets-retired", collection },
  });
}

/**
 * Whether a refusal applies to a `layouts` operation. The carry-over's own
 * calls, and a set's fenced removal, always pass. From the carry-over's first
 * pass every other write is refused: the pass has read the sets, and an edit
 * made after that read would be carried over as it was, then removed. Once
 * the sets are carried over, a read made for someone is refused too.
 */
export function refusesSetsOperation(
  state: { readonly carried: boolean; readonly started: boolean },
  call: {
    readonly operation: string;
    readonly hasUser: boolean;
    readonly context: Record<string, unknown> | undefined;
  }
): boolean {
  if (isCarryOver(call.context)) return false;
  if (call.context?.[LAYOUT_REMOVAL_CONTEXT_KEY] !== undefined) return false;
  if (call.operation !== "read") return state.carried || state.started;
  if (!state.carried) return false;
  return call.hasUser && call.context?.[SETS_READ_CONTEXT_KEY] !== true;
}

/**
 * A page write's data with the retired fields cleared (no set, the switch
 * off): the switch becomes None, and a named set the parts it draws, for each
 * part the write and the copy written to leave. `undefined` when the write
 * sends neither field.
 */
export function withoutRetiredPageFields(
  data: Readonly<Record<string, unknown>>,
  stored?: Readonly<Record<string, unknown>>,
  fromSet?: CarriedParts | null
): Record<string, unknown> | undefined {
  if (!RETIRED_PAGE_FIELDS.some(field => Object.hasOwn(data, field))) {
    return undefined;
  }
  // Cleared rather than left out: the copy written to may still hold a set
  // or the switch, which a partial update would otherwise keep.
  const next: Record<string, unknown> = {
    ...data,
    layout: null,
    noHeaderFooter: false,
  };
  for (const part of ["header", "footer"] as const) {
    if (choosesPart(part, data, stored)) continue;
    const none = PAGE_PART_NONE_FIELDS[part];
    if (legacyOf(data, stored).switchedOff) {
      next[none] = true;
    } else if (fromSet !== undefined && fromSet !== null) {
      // The part the named set draws, as the carry-over would store it.
      next[part] = fromSet[part];
      next[none] = part === "header" ? fromSet.noHeader : fromSet.noFooter;
    }
  }
  return next;
}

/**
 * The set and the switch a page holds once a write lands: each as the write
 * sends it, else as the copy written to holds it.
 */
function legacyOf(
  data: Readonly<Record<string, unknown>>,
  stored: Readonly<Record<string, unknown>> | undefined
): { readonly setId: string | null; readonly switchedOff: boolean } {
  const layout = Object.hasOwn(data, "layout") ? data.layout : stored?.layout;
  const off = Object.hasOwn(data, "noHeaderFooter")
    ? data.noHeaderFooter
    : stored?.noHeaderFooter;
  return { setId: layoutRelationId(layout), switchedOff: off === true };
}

/** Whether a value names a component. */
function namesComponent(value: unknown): boolean {
  return value !== null && value !== undefined && value !== "";
}

/**
 * Whether `part` is chosen on its own, by the page as the write leaves it:
 * each of the part's fields as the write sends it, else as the copy written
 * to holds it. A component named, or None on, chooses the part, and wins over
 * the switch and over a set, as the engine's rule has it. An empty component
 * and None left off, as a create's defaults send them, choose nothing.
 */
function choosesPart(
  part: "header" | "footer",
  data: Readonly<Record<string, unknown>>,
  stored: Readonly<Record<string, unknown>> | undefined
): boolean {
  const none = PAGE_PART_NONE_FIELDS[part];
  const named = Object.hasOwn(data, part) ? data[part] : stored?.[part];
  const off = Object.hasOwn(data, none) ? data[none] : stored?.[none];
  return namesComponent(named) || off === true;
}

/** A read row, or rows, with the retired fields left out. */
function withoutRetiredFieldsRead(data: unknown): unknown {
  const strip = (row: unknown): unknown => {
    if (typeof row !== "object" || row === null) return row;
    const record = row as Record<string, unknown>;
    if (!RETIRED_PAGE_FIELDS.some(field => Object.hasOwn(record, field))) {
      return row;
    }
    const next = { ...record };
    for (const field of RETIRED_PAGE_FIELDS) delete next[field];
    return next;
  };
  return Array.isArray(data) ? data.map(strip) : strip(data);
}

/** Register the refusals, on the RESOLVED slugs. */
export function registerSetsRetirement(args: {
  readonly ctx: RetirementContext;
  readonly layouts: string;
  readonly pages: string;
  readonly retirement: SetsRetirementState;
  /**
   * Whether the carry-over has started on this site: its record is there,
   * read through the caller's transaction where the operation runs in one.
   */
  readonly started: (executor: unknown) => Promise<boolean>;
  /** What a write naming a set keeps for each part, by the shared rule. */
  readonly partsForSet: (setId: string) => Promise<CarriedParts>;
}): void {
  const { ctx, layouts, pages, retirement } = args;
  ctx.hooks.onBeforeOperation(layouts, async call => {
    // The record is read only for a write the carry-over may refuse.
    const started =
      call.operation !== "read" &&
      !retirement.carried &&
      !isCarryOver(call.context) &&
      (await args.started(call.executor));
    if (
      refusesSetsOperation(
        { carried: retirement.carried, started },
        {
          operation: call.operation,
          hasUser: call.user !== undefined,
          context: call.context,
        }
      )
    ) {
      throw setsGone(layouts);
    }
  });
  // Before validation, so the field's own checks never judge a set the
  // write no longer stores. From the carry-over's first pass, not only once
  // it is done: a set named while pages are walked would otherwise reach a
  // page (or its draft) the walk has already passed, and be lost with the
  // sets. Asked of the record only for a write that sends a set or the switch.
  for (const phase of ["beforeCreate", "beforeUpdate"] as const) {
    ctx.hooks.on(phase, pages, async raw => {
      const hook = raw as HookParts;
      const data = hook.data;
      if (typeof data !== "object" || data === null) return undefined;
      const sent = data as Record<string, unknown>;
      if (!RETIRED_PAGE_FIELDS.some(field => Object.hasOwn(sent, field))) {
        return undefined;
      }
      if (isCarryOver(hook.context)) return undefined;
      if (!retirement.carried && !(await args.started(hook.executor))) {
        return undefined;
      }
      // The copy the write lands on: a published page's working draft where
      // it holds one, so its own part choices are the ones kept.
      const stored =
        hook.executor === undefined
          ? await workingCopyOf(hook, pages)
          : hook.originalData;
      // The set and the switch as the page holds them once the write lands:
      // the write's own where it sends them, else the copy's.
      const legacy = legacyOf(
        sent,
        typeof stored === "object" && stored !== null
          ? (stored as Record<string, unknown>)
          : undefined
      );
      const setId = legacy.setId;
      const naming = setId !== null && !legacy.switchedOff;
      // Inside a caller's transaction the sets can't be read on their own
      // connection, so a write naming one there is refused rather than
      // stored without its parts.
      if (naming && hook.executor !== undefined) {
        throw NextlyError.validation({
          errors: [
            {
              path: "layout",
              code: "INVALID",
              message: SET_RETIRED_MESSAGE,
            },
          ],
        });
      }
      const fromSet = naming ? await args.partsForSet(setId) : null;
      return withoutRetiredPageFields(
        sent,
        typeof stored === "object" && stored !== null
          ? (stored as Record<string, unknown>)
          : undefined,
        fromSet
      );
    });
  }
  // Only a read made for a person or an API key: server code, the published
  // route among them, reads the stored values, so a process that has not yet
  // seen an archive bring sets back still draws each page by them.
  ctx.hooks.on("afterRead", pages, raw => {
    const hook = raw as HookParts;
    if (!retirement.carried || isCarryOver(hook.context)) return undefined;
    if (hook.user === undefined || hook.user === null) return undefined;
    return withoutRetiredFieldsRead(hook.data);
  });
}
