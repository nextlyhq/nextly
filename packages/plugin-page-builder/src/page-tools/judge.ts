/**
 * Everything wrong with a page before it is saved, each thing with the block it is about.
 *
 * Two readers of it, and neither is new. The engine's validation names the place of each problem of
 * the document, with a block no site has among them: a save lets such a block through, drawn as
 * nothing, and a coding tool that made its name up has to be told. And the check a save makes first
 * (`fields.check`) says the rest as the person who would save it: what they may change, locks,
 * styles and tokens the site doesn't have, what a placed component makes of the page. Its problems
 * are the field's, in words; the block is found again from the place or the ID in them.
 *
 * What the page had already is not held against a change, here as there.
 *
 * @module page-tools/judge
 */
import {
  findNode,
  isPlainRecord,
  isRichTextValue,
  sameStoredValue,
  validateDocument,
  walkNodes,
  type BlockDocument,
  type BreakpointSet,
  type PropSchema,
  type ValidationIssue,
} from "@nextlyhq/blocks-engine";
import { NextlyError } from "@nextlyhq/plugin-sdk";

import { PAGES_CONTENT_FIELD } from "../collections/pages";
import { blocksOverTextLimit, TEXT_TOO_LONG } from "../fields/blocks-validator";
import type { Definition } from "../plugin-definition/state";
import { siteBreakpoints } from "../site-style";

import type { PageProblem } from "./change-shapes";
import {
  contentOf,
  designOf,
  languageOf,
  limitsOf,
  noSuchPage,
  slugsOf,
  type PlanContext,
} from "./site";

// ============================================================
// Which block a place is in
// ============================================================

/** A place in a page: the block it is in, none for the page itself, and the path as it is told. */
interface Place {
  readonly block: string | null;
  readonly path: string;
}

const isIndex = (step: string | undefined): step is string =>
  step !== undefined && /^\d+$/.test(step);

/** `steps` after what they stand in, as a path is written: `.props.items[2]`. */
const written = (steps: readonly string[]): string =>
  steps.map(step => (/^\d+$/.test(step) ? `[${step}]` : `.${step}`)).join("");

/** The place a JSON pointer into the page names (`/nodes/0/slots/children/1/props/text`). */
function placeAt(pointer: string, document: BlockDocument): Place {
  const steps = pointer
    .split("/")
    .slice(1)
    .map(step => step.replaceAll("~1", "/").replaceAll("~0", "~"));
  const onPage = { block: null, path: written(steps).replace(/^\./, "") };
  if (steps[0] !== "nodes") return onPage;
  let nodes: unknown = document.nodes;
  let at = 1;
  let block: Record<string, unknown> | undefined;
  while (isIndex(steps[at]) && Array.isArray(nodes)) {
    const node: unknown = nodes[Number(steps[at])];
    if (!isPlainRecord(node)) break;
    block = node;
    at += 1;
    if (steps[at] !== "slots" || !isIndex(steps[at + 2])) break;
    nodes = isPlainRecord(node.slots)
      ? node.slots[steps[at + 1] ?? ""]
      : undefined;
    at += 2;
  }
  // One without an ID is named by where it stands.
  return typeof block?.id === "string" && block.id !== ""
    ? {
        block: block.id,
        path: `blocks[${block.id}]${written(steps.slice(at))}`,
      }
    : onPage;
}

const wholeOf = (id: string): Place => ({ block: id, path: `blocks[${id}]` });

const THE_PAGE: Place = { block: null, path: "page" };

// ============================================================
// What the engine finds
// ============================================================

/** The engine's code for a block type the site has none of. */
const NO_SUCH_TYPE = "unknown-node-type";

/** The most problems of one page looked at: each is kept once, and an answer tells fewer. */
const MOST_LOOKED_AT = 1_000;

/** What a page is judged with: the site's blocks and bounds, and its screen sizes as they are now. */
interface JudgedWith {
  readonly def: Definition;
  readonly breakpoints: BreakpointSet;
}

function issuesOf(
  document: BlockDocument,
  stored: BlockDocument | undefined,
  { def, breakpoints }: JudgedWith
): readonly ValidationIssue[] {
  const { blocks } = def;
  return validateDocument(document, {
    breakpoints,
    mode: "forgiving",
    registry: blocks.lookup(),
    nesting: blocks.nestingSource(),
    definitions: blocks.blockSource(),
    limits: limitsOf(def),
    ...(stored === undefined ? {} : { stored: [stored] }),
  }).issues.slice(0, MOST_LOOKED_AT);
}

const keyOf = ({ code, message }: ValidationIssue, { path }: Place): string =>
  `${code}\n${path}\n${message}`;

/** What the engine says of `document`, less what it says of the page as it is stored. */
function ofTheDocument(
  document: BlockDocument,
  stored: BlockDocument | undefined,
  using: JudgedWith
): PageProblem[] {
  const before = new Set(
    stored === undefined
      ? []
      : issuesOf(stored, stored, using).map(issue =>
          keyOf(issue, placeAt(issue.path, stored))
        )
  );
  return issuesOf(document, stored, using).flatMap((issue): PageProblem[] => {
    const place = placeAt(issue.path, document);
    const isOld = before.has(keyOf(issue, place));
    // A warning about what was there already isn't about this change.
    if (isOld && issue.severity === "warning") return [];
    const { code, message, suggestion } = issue;
    return [
      {
        ...place,
        code,
        message,
        // One the page has already, from a plugin that is gone, was passed over above.
        severity: code === NO_SUCH_TYPE ? "error" : issue.severity,
        ...(suggestion === undefined ? {} : { suggestion }),
      },
    ];
  });
}

/** The code of a prop no declaration of its block names. */
const UNKNOWN_SETTING = "UNKNOWN_SETTING";

/** The code of a value that isn't one its prop is declared to take. */
const WRONG_SETTING = "WRONG_SETTING";

/** The values a prop of choices is declared with; none where it says none. */
const choicesOf = ({ options }: PropSchema): string[] =>
  (Array.isArray(options) ? (options as unknown[]) : []).flatMap(option => {
    const value = isPlainRecord(option) ? option.value : option;
    return typeof value === "string" || typeof value === "number"
      ? [String(value)]
      : [];
  });

/** What a prop is declared to take where `value` isn't that, or undefined where it is. */
function otherThan(schema: PropSchema, value: unknown): string | undefined {
  switch (schema.type) {
    case "text":
    case "textarea":
    case "richText":
      return typeof value === "string" || isRichTextValue(value)
        ? undefined
        : "a text";
    case "url":
    case "media":
    case "upload":
      return typeof value === "string" ? undefined : "a text";
    case "number":
      return typeof value === "number" ? undefined : "a number";
    case "checkbox":
      return typeof value === "boolean" ? undefined : "true or false";
    case "array":
      return Array.isArray(value) ? undefined : "a list";
    case "select": {
      const choices = choicesOf(schema);
      return choices.length === 0 || choices.includes(String(value))
        ? undefined
        : `one of ${choices.join(", ")}`;
    }
    // A type of the block's own, whose values only its block knows.
    default:
      return undefined;
  }
}

/** Whether a prop holds nothing, which every block takes as its usual. */
const isUnset = (value: unknown): boolean =>
  value === undefined || value === null || value === "";

/**
 * The props that `document` gives a block and nothing in the block's declaration names, or with a
 * value the declaration doesn't take: saved, and most likely drawn as nothing or as something else. A
 * warning, since a block may read what it doesn't declare, and the editor lets such a page be saved.
 */
export function settingWarnings(
  document: BlockDocument,
  stored: BlockDocument | undefined,
  def: Definition
): PageProblem[] {
  const found: PageProblem[] = [];
  walkNodes(document.nodes, node => {
    const definition = def.blocks.get(node.type);
    if (definition?.props === undefined || !isPlainRecord(node.props)) return;
    const declared: Readonly<Record<string, PropSchema | undefined>> =
      definition.props;
    const known = new Set(
      [
        declared,
        definition.defaultProps ?? {},
        definition.example.props,
      ].flatMap(Object.keys)
    );
    const before = stored && findNode(stored.nodes, node.id)?.props;
    const warn = (name: string, code: string, message: string) =>
      found.push({
        block: node.id,
        path: `blocks[${node.id}].props.${name}`,
        code,
        message,
        severity: "warning",
      });
    for (const [name, value] of Object.entries(node.props)) {
      const had = before && Object.hasOwn(before, name);
      if (!known.has(name)) {
        if (had) continue;
        warn(
          name,
          UNKNOWN_SETTING,
          `${node.type} has no setting "${name}", so this would show nowhere. It has: ${[...known].join(", ")}.`
        );
        continue;
      }
      const schema = Object.hasOwn(declared, name) ? declared[name] : undefined;
      if (schema === undefined || isUnset(value)) continue;
      const takes = otherThan(schema, value);
      if (takes === undefined) continue;
      if (had && sameStoredValue(before[name], value)) continue;
      warn(
        name,
        WRONG_SETTING,
        `The setting "${name}" of ${node.type} takes ${takes}, so this would show as something else, or not at all.`
      );
    }
  });
  return found;
}

/** What is wrong with the page by itself, and worth knowing of it: its person isn't asked about. */
export async function problemsAlone(
  document: BlockDocument,
  stored: BlockDocument | undefined,
  def: Definition
): Promise<PageProblem[]> {
  const breakpoints = siteBreakpoints(await designOf(def));
  return [
    ...ofTheDocument(document, stored, { def, breakpoints }),
    ...settingWarnings(document, stored, def),
  ];
}

// ============================================================
// What the save's own check finds
// ============================================================

/** A place in the page, as a problem of its field says it. */
const POINTER = /\/(?:nodes|settings)(?:\/[^\s:]+)*/;

/** The codes that name a style or a token by its ID, which the blocks using it hold. */
const NAME_WHAT_BLOCKS_USE: ReadonlySet<string> = new Set([
  "unknown-class",
  "unknown-token",
]);

/** The blocks that `message` names by an ID, or that hold the ID it names. */
function blocksNamed(
  { code, message }: FieldProblem,
  { nodes }: BlockDocument
): string[] {
  const named = new Set(
    [...message.matchAll(/"([^"]{1,200})"/g)].map(([, name]) => name ?? "")
  );
  if (named.size === 0) return [];
  const found: string[] = [];
  walkNodes(nodes, node => {
    const { slots: _slots, ...own } = node;
    const holds = () => {
      const text = JSON.stringify(own);
      return [...named].some(name => text.includes(JSON.stringify(name)));
    };
    if (named.has(node.id) || (NAME_WHAT_BLOCKS_USE.has(code) && holds())) {
      found.push(node.id);
    }
  });
  return found;
}

/** A problem as the check of a field, or a save, tells it. */
export interface FieldProblem {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

/** What the pages' field puts before a problem that names no place in it: its label. */
const FIELD_LABEL = /^Page Builder: /;

/** The start of a path that the page's blocks are at, in the check's words and in a save's. */
const OF_THE_BLOCKS = [PAGES_CONTENT_FIELD, `fields.${PAGES_CONTENT_FIELD}`];

/** What a field's validation says where it stopped telling: the engine's list goes on. */
const TOO_MANY = "TOO_MANY_ISSUES";

/** `found`, problems of the page's fields, each with the block it is about. */
export function placedProblems(
  found: readonly FieldProblem[],
  document: BlockDocument,
  def: Definition
): PageProblem[] {
  const overLimit = found.some(({ code }) => code === TEXT_TOO_LONG)
    ? blocksOverTextLimit(document, def.blocks)
    : [];
  return found.flatMap((each): PageProblem[] => {
    const { path, code, message } = each;
    const at = (place: Place, said = message): PageProblem => ({
      ...place,
      code,
      message: said,
      severity: "error",
    });
    if (!OF_THE_BLOCKS.includes(path)) return [at({ block: null, path })];
    const pointer = POINTER.exec(message)?.[0];
    if (pointer !== undefined) {
      const said = message.slice(message.indexOf(pointer) + pointer.length);
      return [at(placeAt(pointer, document), said.replace(/^:\s*/, ""))];
    }
    const blocks =
      code === TEXT_TOO_LONG
        ? overLimit
            .filter(({ says }) => message.endsWith(says))
            .map(({ id }) => id)
        : blocksNamed(each, document);
    const said = message.replace(FIELD_LABEL, "");
    return blocks.length === 0
      ? [at(THE_PAGE, said)]
      : [...new Set(blocks)].map(id => at(wholeOf(id), said));
  });
}

/** `first`, and those of `then` that don't say the same of the same place. */
export function together(
  first: readonly PageProblem[],
  then: readonly PageProblem[]
): PageProblem[] {
  const said = new Set(
    first
      .filter(({ severity }) => severity === "error")
      .map(({ code, path }) => `${code}\n${path}`)
  );
  return [
    ...first,
    ...then.filter(
      ({ code, path }) =>
        !said.has(`${code}\n${path}`) && !(code === TOO_MANY && said.size > 0)
    ),
  ];
}

/** What the save of this page would be refused for, asked as the person who would save it. */
async function problemsOfTheSave(
  context: PlanContext,
  def: Definition,
  { id, locale }: { readonly id: string; readonly locale?: string | undefined },
  document: BlockDocument
): Promise<PageProblem[]> {
  const checked = await contentOf(context).fields.check({
    collection: slugsOf(def).pages,
    id,
    ...(await languageOf(context, def, locale)),
    data: { [PAGES_CONTENT_FIELD]: document },
    // As a save has them judged: who may change what, and what the page has already.
    typesToldOfSave: true,
  });
  switch (checked.kind) {
    case "checked":
      return placedProblems(checked.problems, document, def);
    case "not-allowed":
      throw NextlyError.forbidden({
        publicData: { draftRefusal: "not-allowed" },
        logContext: { reason: "page-tools-not-allowed" },
      });
    default:
      throw noSuchPage();
  }
}

/** Everything wrong with `document` as the page `of`, which `stored` is now. */
export async function problemsOf(
  context: PlanContext,
  def: Definition,
  of: { readonly id: string; readonly locale?: string | undefined },
  stored: BlockDocument,
  document: BlockDocument
): Promise<PageProblem[]> {
  return together(
    await problemsAlone(document, stored, def),
    await problemsOfTheSave(context, def, of, document)
  );
}

export const isError = ({ severity }: PageProblem): boolean =>
  severity === "error";
