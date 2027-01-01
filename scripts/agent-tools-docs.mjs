#!/usr/bin/env node

/**
 * The docs page of what agents can do lists exactly the tools `nextly mcp` serves on a person's
 * own machine.
 *
 * That door's checked-in tool list (`packages/plugin-mcp/src/engine/__snapshots__/core-local.json`)
 * holds every tool as an agent sees it, and the plugin's own test holds it to the tools the door
 * builds. This script writes the page's part between the `agent-tools` markers from that file, and
 * `agent-tools-docs.test.mjs` fails while the two differ, by a changed tool or by an edit between
 * the markers. The words around the markers are written by hand.
 *
 * A door or a kind of input this script has no words for is refused by name, so the page can't say
 * less than a tool takes.
 *
 * Usage:
 *   node scripts/agent-tools-docs.mjs           check; exit 1 when they differ
 *   node scripts/agent-tools-docs.mjs --write   rewrite the page's part from the tool list
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isCliEntry } from "./cli-entry.mjs";

export const SNAPSHOT_PATH =
  "packages/plugin-mcp/src/engine/__snapshots__/core-local.json";
export const PAGE_PATH = "docs/plugins/mcp/what-agents-can-do.mdx";
export const WRITE_COMMAND = "node scripts/agent-tools-docs.mjs --write";

const START = "{/* agent-tools start */}";
const END = "{/* agent-tools end */}";

const code = value => `\`${value}\``;
const count = (n, one, many) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const either = values =>
  values.length < 2
    ? values.join("")
    : `${values.slice(0, -1).join(", ")} or ${values.at(-1)}`;

/**
 * Words from the tool list as page text. MDX reads `{` and `<` as code and Markdown reads `*` as
 * emphasis, as it does a `_` at a word's edge, so each is written as itself outside a code span;
 * inside one all are text already.
 */
export function prose(text) {
  return text
    .split(/(`[^`]*`)/)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(/[\\`{}<*[\]]|(?<!\w)_|_(?!\w)/g, "\\$&")
    )
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

/** What a tool does to a site's content, from its hints. */
function effect({ name, annotations }) {
  if (
    typeof annotations?.readOnlyHint !== "boolean" ||
    typeof annotations.destructiveHint !== "boolean"
  ) {
    throw new Error(
      `the tool \`${name}\` doesn't say whether it only reads, or whether it can remove something`
    );
  }
  if (annotations.readOnlyHint) return "Only reads";
  return annotations.destructiveHint ? "Can change or remove" : "Can change";
}

/** What JSON Schema says beside a value's kind, which the words of each kind below cover. */
const COVERED = {
  enum: ["enum"],
  string: ["minLength", "maxLength"],
  integer: ["minimum", "maximum"],
  boolean: [],
  array: ["items", "minItems", "maxItems"],
  object: ["properties", "required", "additionalProperties", "propertyNames"],
};

/** Whether a rule on an object's keys says no more than that they are text, as every JSON key is. */
const anyKey = names =>
  names?.type === "string" && Object.keys(names).length === 1;

/** What an object takes for the keys it doesn't name: `false` for none, `true` for anything, or what each takes. */
function otherKeys({ additionalProperties: others = true }) {
  return typeof others === "object" && Object.keys(others).length === 0
    ? true
    : others;
}

function kindOf(schema) {
  if (schema.enum) return "enum";
  return typeof schema.type === "string" && Object.hasOwn(COVERED, schema.type)
    ? schema.type
    : undefined;
}

const characters = n => count(n, "character", "characters");

/** Text with its bounds. One character at least goes without saying; text that may be empty says so. */
function textWords({ minLength = 0, maxLength }) {
  if (minLength > 1)
    return maxLength === undefined
      ? `text, at least ${characters(minLength)}`
      : `text, from ${minLength} to ${characters(maxLength)}`;
  const words =
    maxLength === undefined ? "text" : `text, at most ${characters(maxLength)}`;
  return minLength === 1 ? words : `${words}, or empty`;
}

/** How long a list may be, as it stands after "a list". */
function lengthWords({ minItems = 0, maxItems }) {
  if (minItems > 0)
    return maxItems === undefined
      ? ` of at least ${minItems}`
      : ` of ${minItems} to ${maxItems}`;
  return maxItems === undefined ? "" : ` of at most ${maxItems}`;
}

const WORDS = {
  enum: schema => either(schema.enum.map(value => code(value))),
  string: textWords,
  integer({ minimum, maximum: most }) {
    // The largest whole number JavaScript counts to is no bound anybody would meet.
    const maximum = most === Number.MAX_SAFE_INTEGER ? undefined : most;
    if (minimum !== undefined && maximum !== undefined)
      return `a whole number from ${minimum} to ${maximum}`;
    if (minimum !== undefined) return `a whole number, at least ${minimum}`;
    return maximum === undefined
      ? "a whole number"
      : `a whole number, at most ${maximum}`;
  },
  boolean: () => "`true` or `false`",
  array: (schema, where) =>
    `a list${lengthWords(schema)}, each ${taken(schema.items ?? {}, `${where}[]`)}`,
  /**
   * Its keys, then what each takes. A key that may be left out says so, and so does a value that takes other keys.
   * One that names no key and takes any is told by what each key takes.
   */
  object(schema, where) {
    const { properties = {}, required = [] } = schema;
    const others = otherKeys(schema);
    const other =
      typeof others === "object" ? taken(others, `${where}.*`) : "anything";
    if (Object.keys(properties).length === 0 && others !== false)
      return `an object; each key takes ${other}`;
    const keys = Object.entries(properties).map(
      ([name, schema]) =>
        `${code(name)}${required.includes(name) ? "" : ", if given"}: ${taken(schema, `${where}.${name}`)}`
    );
    if (others !== false) keys.push(`other keys: ${other}`);
    return `${code(`{ ${Object.keys(properties).join(", ")} }`)} (${keys.join("; ")})`;
  },
};

/** What an input takes, in words. `where` names it in a refusal. */
function taken(schema, where) {
  if (schema.anyOf)
    return either(
      schema.anyOf.map((shape, index) => taken(shape, `${where}/${index + 1}`))
    );
  const kind = kindOf(schema);
  const known = [
    "type",
    "description",
    "default",
    ...(kind ? COVERED[kind] : []),
  ];
  const unknown = Object.keys(schema).filter(
    key =>
      !known.includes(key) ||
      (key === "propertyNames" && !anyKey(schema.propertyNames))
  );
  if (!kind || unknown.length > 0) {
    throw new Error(
      `this script has no words for what \`${where}\` takes (${unknown.join(", ") || JSON.stringify(schema.type)})`
    );
  }
  return WORDS[kind](schema, where);
}

function inputLine(tool, name, schema) {
  const required = tool.inputSchema.required?.includes(name)
    ? " (required)"
    : "";
  const fallback =
    schema.default === undefined
      ? ""
      : `, ${code(schema.default)} unless given`;
  const words = schema.description
    ? ` ${sentence(prose(schema.description))}`
    : "";
  return `- **${code(name)}**${required}: ${taken(schema, `${tool.name}.${name}`)}${fallback}.${words}`;
}

const sentence = text => (/[.!?]$/.test(text) ? text : `${text}.`);

function toolSection(tool) {
  const inputs = Object.entries(tool.inputSchema.properties ?? {});
  const before = tool.oldNames?.length
    ? [`It still answers to ${either(tool.oldNames.map(code))}.`]
    : [];
  return [
    `### ${code(tool.name)}`,
    `${sentence(prose(tool.title))} ${effect(tool)}.`,
    ...before,
    inputs.length === 0
      ? "It takes no input."
      : inputs
          .map(([name, schema]) => inputLine(tool, name, schema))
          .join("\n"),
    "What the agent is told of it:",
    `> ${prose(tool.description)}`,
  ].join("\n\n");
}

/** A table whose columns are padded as Prettier pads them. A `|` in a cell would end it. */
function table(rows) {
  const cells = rows.map(row => row.map(cell => cell.replaceAll("|", "\\|")));
  const widths = cells[0].map((_, column) =>
    Math.max(...cells.map(row => row[column].length))
  );
  const line = row =>
    `| ${row.map((cell, column) => cell.padEnd(widths[column])).join(" | ")} |`;
  return [
    line(cells[0]),
    line(widths.map(width => "-".repeat(width))),
    ...cells.slice(1).map(line),
  ].join("\n");
}

/** The page's generated part, from the tool list. */
export function renderTools({ door, tools }) {
  if (door !== "local")
    throw new Error(
      `the page speaks of \`nextly mcp\` on a person's own machine, and this is the tool list of "${door}"`
    );
  if (!Array.isArray(tools) || tools.length === 0)
    throw new Error("the tool list holds no tool");
  const reading = tools.filter(tool => effect(tool) === "Only reads").length;
  const summary =
    reading === tools.length
      ? `${count(reading, "tool", "tools")}. None changes, publishes or removes anything.`
      : `${count(tools.length, "tool", "tools")}, of which ${tools.length - reading} can change something.`;
  return [
    summary,
    table([
      ["Tool", "What it does", "Effect"],
      ...tools.map(tool => [code(tool.name), prose(tool.title), effect(tool)]),
    ]),
    ...tools.map(toolSection),
  ].join("\n\n");
}

/** The page's three parts: before the generated one, that one, and after it. */
function parts(page) {
  const text = page.replace(/\r\n/g, "\n");
  const [before, rest, ...more] = text.split(START);
  const [generated, after, ...others] = (rest ?? "").split(END);
  if (
    after === undefined ||
    more.length > 0 ||
    others.length > 0 ||
    before.includes(END)
  ) {
    throw new Error(
      `${PAGE_PATH} needs one "${START}" followed by one "${END}"`
    );
  }
  return { before, generated, after };
}

/** `page` with its generated part made from `list`. */
export function pageFor(page, list) {
  const { before, after } = parts(page);
  return `${before}${START}\n\n${renderTools(list)}\n\n${END}${after}`;
}

/** Why the page doesn't match the tool list, or undefined when it does. */
export function difference(page, list) {
  const found = parts(page).generated.split("\n");
  const expected = parts(pageFor(page, list)).generated.split("\n");
  const at = expected.findIndex((line, index) => line !== found[index]);
  if (at === -1 && found.length === expected.length) return undefined;
  const line = at === -1 ? expected.length : at;
  return (
    `${PAGE_PATH} doesn't match the tools in ${SNAPSHOT_PATH}. The first difference, in the part between the markers: ` +
    `expected ${JSON.stringify(expected[line] ?? "(nothing)")}, found ${JSON.stringify(found[line] ?? "(nothing)")}. ` +
    `That part is written by \`${WRITE_COMMAND}\`.`
  );
}

/** Checks or rewrites the page under `root`. Returns the exit code and the line to print. */
export function run({ root, write = false }) {
  const pagePath = join(root, PAGE_PATH);
  const page = readFileSync(pagePath, "utf8");
  const list = JSON.parse(readFileSync(join(root, SNAPSHOT_PATH), "utf8"));
  if (write) {
    writeFileSync(pagePath, pageFor(page, list));
    return {
      code: 0,
      line: `${PAGE_PATH}: written from ${count(list.tools.length, "tool", "tools")}`,
    };
  }
  const problem = difference(page, list);
  return problem
    ? { code: 1, line: problem }
    : { code: 0, line: `${PAGE_PATH} matches the tool list` };
}

if (isCliEntry(import.meta.url)) {
  const { code: exit, line } = run({
    root: join(dirname(fileURLToPath(import.meta.url)), ".."),
    write: process.argv.includes("--write"),
  });
  (exit === 0 ? console.log : console.error)(line);
  process.exitCode = exit;
}
