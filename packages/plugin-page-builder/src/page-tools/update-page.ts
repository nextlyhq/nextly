/**
 * Changes the draft of a page for a coding tool: the page as a whole, or single blocks of it.
 *
 * The change is made to the draft as it stands, judged, and saved by core's one change of a draft
 * (`context.drafts`), the way a change of any other entry is: as the person, from the revision they
 * read, not while somebody has the page open, and never where visitors would see it at once. What
 * the save says no to is told with the block it is about, and then nothing is saved.
 *
 * @module page-tools/update-page
 */
import {
  isPlainRecord,
  sameStoredValue,
  walkNodes,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { NextlyError } from "@nextlyhq/plugin-sdk";

import { PAGES_CONTENT_FIELD } from "../collections/pages";
import type { Definition } from "../plugin-definition/state";

import {
  PROBLEMS_TOLD,
  type PageProblem,
  type UpdatePageInput,
  type UpdatePageOutput,
} from "./change-shapes";
import { changed } from "./check-page";
import {
  isError,
  placedProblems,
  problemsAlone,
  problemsOf,
  type FieldProblem,
} from "./judge";
import { sidesOf, toldWithout } from "./shown";
import {
  adminPathOf,
  documentIn,
  languageOf,
  pageRow,
  slugsOf,
  type PlanContext,
  type RunContext,
} from "./site";

type Drafts = NonNullable<PlanContext["drafts"]>;
type DraftChange = Parameters<Drafts["save"]>[0];

/** What a planned change answers in its place. */
type Plan = Awaited<ReturnType<Drafts["plan"]>>;

/** Core's change of a draft, which it hands every operation that saves drafts only. */
function draftsOf({ drafts }: PlanContext): Drafts {
  if (drafts === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "page-tools-without-drafts" },
    });
  }
  return drafts;
}

/** The refusal of a change, with each thing wrong by its place and with its block, but a hidden one's. */
function refused(
  all: readonly PageProblem[],
  hidden: ReadonlySet<string>,
  cause?: Error
): NextlyError {
  const problems = toldWithout(hidden, all);
  const told = problems.slice(0, PROBLEMS_TOLD);
  const more = problems.length - told.length;
  return NextlyError.validation({
    errors: [
      ...told.map(({ block, path, code, message, suggestion }) => ({
        path,
        code,
        message: `${block === null ? "" : `Block "${block}": `}${message}${suggestion === undefined ? "" : ` ${suggestion}`}`,
      })),
      ...(more > 0
        ? [
            {
              path: "",
              code: "MORE_PROBLEMS",
              message: `There are ${more} more. Correct these first.`,
            },
          ]
        : []),
    ],
    logContext: { reason: "page-tools-change-refused" },
    ...(cause === undefined ? {} : { cause }),
  });
}

// ============================================================
// What the save alone finds
// ============================================================

/** What core refuses a text with that couldn't be had back once it is written over. */
const NOT_KEPT = "TEXT_NOT_KEPT";

/** A text of this many characters is somebody's writing, as core counts one. */
const LONG_TEXT = 200;

const holdsLongText = (value: unknown): boolean =>
  typeof value === "string"
    ? value.length >= LONG_TEXT
    : typeof value === "object" &&
      value !== null &&
      Object.values(value).some(holdsLongText);

/** The blocks of `before` with writing in them that `after` has otherwise, or not at all. */
function blocksWrittenOver(
  before: BlockDocument,
  after: BlockDocument
): string[] {
  const now = new Map<string, BlockNode>();
  walkNodes(after.nodes, node => void now.set(node.id, node));
  const over: string[] = [];
  walkNodes(before.nodes, ({ id, props }) => {
    // A rich text is a tree of short ones, so any that says much is long as JSON.
    const isWriting = holdsLongText(props) || hasRichText(props);
    if (isWriting && !sameStoredValue(props, now.get(id)?.props)) over.push(id);
  });
  return over;
}

/** Whether any of `props` is a rich text: a document of its own, with a root. */
const hasRichText = (props: unknown): boolean =>
  isPlainRecord(props) &&
  Object.values(props).some(
    value => isPlainRecord(value) && isPlainRecord(value.root)
  );

/** What a refused save says is wrong, each thing with its block; undefined for any other error. */
function problemsIn(
  error: unknown,
  before: BlockDocument,
  after: BlockDocument,
  def: Definition
): PageProblem[] | undefined {
  if (!NextlyError.is(error)) return undefined;
  const { errors } = (error.publicData ?? {}) as { errors?: unknown };
  if (!Array.isArray(errors)) return undefined;
  const found = errors as FieldProblem[];
  const others = found.filter(({ code }) => code !== NOT_KEPT);
  if (others.length === found.length) {
    return placedProblems(found, after, def);
  }
  const blocks = blocksWrittenOver(before, after);
  const said = (block: string | null): PageProblem => ({
    block,
    path: block === null ? "page" : `blocks[${block}]`,
    code: "PAGE_TEXT_NOT_KEPT",
    message:
      "A text here would be written over or removed that no version of the page keeps, so it couldn't be had back. Leave most of it as it is, or have a person do it in the editor.",
    severity: "error",
  });
  return [
    ...placedProblems(others, after, def),
    ...(blocks.length === 0 ? [said(null)] : blocks.map(said)),
  ];
}

// ============================================================
// Looking, and saving
// ============================================================

/** A change that can be saved, as far as the page alone tells. */
interface Ready {
  readonly change: DraftChange;
  readonly before: BlockDocument;
  readonly after: BlockDocument;
  readonly added: { id: string; type: string }[];
  readonly warnings: PageProblem[];
  /** The IDs of the blocks that this site doesn't show when the page is read. */
  readonly hidden: ReadonlySet<string>;
}

/** The page as the change leaves it, or the refusal of one with something wrong in it. */
async function ready(
  context: PlanContext,
  def: Definition,
  input: UpdatePageInput
): Promise<Ready> {
  const { id, rev, locale } = input;
  const target = {
    collection: slugsOf(def).pages,
    id,
    rev,
    ...(await languageOf(context, def, locale)),
  };
  // Refused here where the page has moved on or is open, before anything of the change is judged by
  // a page it wasn't made from. This is the page as it is stored, which the change is made to.
  const row = await draftsOf(context).open(target);
  const before = documentIn(row, def);
  const shown = documentIn(await pageRow(context, def, { id, locale }), def);
  const { hidden } = sidesOf(before, shown);
  const made = await changed(context, def, { before, shown }, input);
  const after = made.document;
  const found = [
    ...made.problems,
    ...(await problemsAlone(after, before, def)),
  ];
  if (found.some(isError)) {
    // All of it at once, the save's own findings too, so that one more try can be the right one.
    const all = [
      ...made.problems,
      ...(await problemsOf(context, def, { id, locale }, before, after)),
    ];
    throw refused(all.filter(isError), hidden);
  }
  return {
    change: {
      ...target,
      fields: {
        // As stored where nothing is asked for: bringing its blocks up to date alone is no change.
        [PAGES_CONTENT_FIELD]: sameStoredValue(before, after)
          ? (row[PAGES_CONTENT_FIELD] ?? null)
          : after,
      },
    },
    before,
    after,
    added: [...made.added],
    warnings: toldWithout(hidden, found).slice(0, PROBLEMS_TOLD),
    hidden,
  };
}

/** Runs `ask`, a question of core's about `change`, telling what it is refused for by its blocks. */
async function asking<T>(
  { before, after, hidden }: Ready,
  def: Definition,
  ask: () => Promise<T>
): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    const problems = problemsIn(error, before, after, def);
    throw problems === undefined
      ? error
      : refused(problems, hidden, error instanceof Error ? error : undefined);
  }
}

/** What saving the change would do, with nothing saved. */
export async function planPageUpdate(
  context: PlanContext,
  def: Definition,
  input: UpdatePageInput
): Promise<Plan> {
  const made = await ready(context, def, input);
  const plan = await asking(made, def, () =>
    draftsOf(context).plan(made.change)
  );
  const isSame = sameStoredValue(made.before, made.after);
  const { goesLiveAt } = (plan.foretold ?? {}) as { goesLiveAt?: string };
  const foretold: UpdatePageOutput = {
    id: input.id,
    ...(input.locale === undefined ? {} : { locale: input.locale }),
    saved: isSame ? "nothing" : "not yet",
    _rev: input.rev,
    ...(goesLiveAt === undefined ? {} : { goesLiveAt }),
    added: made.added,
    warnings: made.warnings,
    adminPath: adminPathOf(def, input.id),
  };
  return { ...plan, foretold };
}

/** Saves the change as the page's draft. */
export async function updatePage(
  context: RunContext,
  def: Definition,
  input: UpdatePageInput
): Promise<UpdatePageOutput> {
  const made = await ready(context, def, input);
  const { saved, _rev, goesLiveAt, adminPath } = await asking(made, def, () =>
    draftsOf(context).save(made.change)
  );
  return {
    id: input.id,
    ...(input.locale === undefined ? {} : { locale: input.locale }),
    saved,
    ...(_rev === undefined ? {} : { _rev }),
    ...(goesLiveAt === undefined ? {} : { goesLiveAt }),
    added: made.added,
    warnings: made.warnings,
    adminPath,
  };
}
