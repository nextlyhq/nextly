import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { compile } from "@mdx-js/mdx";
import { afterEach, describe, expect, it } from "vitest";

import {
  difference,
  PAGE_PATH,
  pageFor,
  prose,
  renderTools,
  run,
  SNAPSHOT_PATH,
  WRITE_COMMAND,
} from "./agent-tools-docs.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = path => readFileSync(join(ROOT, path), "utf8");

const page = read(PAGE_PATH);
const snapshot = () => JSON.parse(read(SNAPSHOT_PATH));

/** A tool list of one tool, with `change` over a plain one. */
const listOf = change => ({
  door: "local",
  tools: [
    {
      name: "find_things",
      title: "Find things",
      description: "Finds things.",
      annotations: { readOnlyHint: true, destructiveHint: false },
      inputSchema: { type: "object", properties: {} },
      oldNames: [],
      ...change,
    },
  ],
});
const inputOf = (tools, tool, input) =>
  tools.find(({ name }) => name === tool).inputSchema.properties[input];
const taking = schema =>
  listOf({ inputSchema: { type: "object", properties: { thing: schema } } });

describe("the page of what agents can do", () => {
  it(`matches the tools nextly mcp serves; \`${WRITE_COMMAND}\` writes it`, () => {
    expect(difference(page, snapshot())).toBeUndefined();
  });

  it("names every tool of the list, and every input of each", () => {
    const { tools } = snapshot();
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      const section =
        page.split(`### \`${tool.name}\`\n`)[1]?.split("\n### ")[0] ?? "";
      for (const input of Object.keys(tool.inputSchema.properties)) {
        expect(section, `${tool.name}.${input}`).toContain(
          `- **\`${input}\`**`
        );
      }
    }
  });
});

describe("what makes the page and the list differ", () => {
  it.each([
    ["a title", ([tool]) => (tool.title = "Another title")],
    ["a description", ([tool]) => (tool.description += " One more sentence.")],
    ["a name", ([tool]) => (tool.name = "renamed")],
    [
      "a hint",
      ([tool]) =>
        (tool.annotations.readOnlyHint = !tool.annotations.readOnlyHint),
    ],
    [
      "an input's words",
      ([tool]) =>
        (tool.inputSchema.properties.collection.description = "Another"),
    ],
    [
      "an input's bounds",
      ([tool]) => (tool.inputSchema.properties.collection.maxLength = 7),
    ],
    [
      "an input's lower bound",
      ([tool]) => (tool.inputSchema.properties.collection.minLength = 20),
    ],
    [
      "an input that may now be empty",
      ([tool]) => delete tool.inputSchema.properties.collection.minLength,
    ],
    [
      "a list's lower bound",
      tools => (inputOf(tools, "find_entries", "fields").minItems = 10),
    ],
    [
      "a bound inside a value with keys",
      tools =>
        (inputOf(
          tools,
          "get_review_state",
          "document"
        ).anyOf[0].properties.collection.maxLength = 7),
    ],
    [
      "a key that may now be left out",
      tools =>
        inputOf(tools, "get_review_state", "document").anyOf[0].required.pop(),
    ],
    [
      "a value that now takes other keys",
      tools =>
        delete inputOf(tools, "get_review_state", "document").anyOf[0]
          .additionalProperties,
    ],
    [
      "an input that became required",
      ([tool]) => (tool.inputSchema.required = ["collection"]),
    ],
    [
      "a new input",
      ([tool]) => (tool.inputSchema.properties.extra = { type: "boolean" }),
    ],
    ["an old name", ([tool]) => tool.oldNames.push("former_name")],
    ["a tool more", tools => tools.push({ ...tools[0], name: "one_more" })],
    ["a tool less", tools => tools.pop()],
    ["the order", tools => tools.reverse()],
  ])("%s in the list, changed without the page", (_, change) => {
    const list = snapshot();
    change(list.tools);
    const problem = difference(page, list);
    expect(problem).toContain(PAGE_PATH);
    expect(problem).toContain(WRITE_COMMAND);
    expect(difference(pageFor(page, list), list)).toBeUndefined();
  });

  it("an edit between the markers, and none outside them", () => {
    const list = snapshot();
    expect(
      difference(page.replace("### `find_entries`", "### `find_entry`"), list)
    ).toContain("find_entry`");
    expect(
      difference(
        page.replace(
          "{/* agent-tools end */}",
          "One line more.\n\n{/* agent-tools end */}"
        ),
        list
      )
    ).toContain("One line more.");
    expect(difference(`${page}\nOne line more.\n`, list)).toBeUndefined();
    expect(difference(page.replaceAll("\n", "\r\n"), list)).toBeUndefined();
  });

  it.each([
    [
      "no markers",
      text => text.replaceAll(/\{\/\* agent-tools (start|end) \*\/\}/g, ""),
    ],
    ["no end", text => text.replace("{/* agent-tools end */}", "")],
    ["a second start", text => `${text}\n{/* agent-tools start */}\n`],
    ["the end first", text => `{/* agent-tools end */}\n${text}`],
  ])("a page with %s is refused", (_, change) => {
    expect(() => difference(change(page), snapshot())).toThrow(/needs one/);
  });
});

describe("the tools' words on the page", () => {
  const hostile =
    'Send {"a": 1} or <b>, *not* [this](x), `{ x }` | a lone ` and \\ too';

  it("are text, whatever they hold, and never code of the page", async () => {
    expect(prose("a {b} `{c}`")).toBe("a \\{b\\} `{c}`");
    expect(prose("_rev of a_b, `_rev`")).toBe("\\_rev of a_b, `_rev`");
    const list = listOf({
      title: hostile,
      description: hostile,
      inputSchema: {
        type: "object",
        properties: { thing: { type: "string", description: hostile } },
      },
    });
    const compiled = String(
      await compile(renderTools(list), { format: "mdx" })
    );
    for (const element of ["b", "em", "a"])
      expect(compiled).not.toContain(`_components.${element},`);
    expect(compiled).toContain('{\\"a\\": 1} or <b>, *not* [this](x), ');
    // The control: unescaped, the same words are not text.
    await expect(compile(hostile, { format: "mdx" })).rejects.toThrow();
  });

  it("keep a table's columns when a title holds a bar", () => {
    const row = renderTools(listOf({ title: "This | that" }))
      .split("\n")
      .find(line => line.startsWith("| `find_things`"));
    expect(row).toContain("This \\| that");
  });

  it("say of each tool whether it only reads", () => {
    const changing = destructiveHint =>
      renderTools(
        listOf({ annotations: { readOnlyHint: false, destructiveHint } })
      );
    expect(renderTools(listOf({}))).toContain("Find things. Only reads.");
    expect(renderTools(listOf({}))).toContain(
      "1 tool. None changes, publishes or removes anything."
    );
    expect(changing(false)).toContain("Find things. Can change.");
    expect(changing(true)).toContain("Find things. Can change or remove.");
    expect(changing(false)).toContain(
      "1 tool, of which 1 can change something."
    );
  });

  it.each([
    [{ type: "string" }, "text, or empty."],
    [{ type: "string", minLength: 1 }, "text."],
    [
      { type: "string", minLength: 1, maxLength: 1 },
      "text, at most 1 character.",
    ],
    [{ type: "string", maxLength: 9 }, "text, at most 9 characters, or empty."],
    [{ type: "string", minLength: 2 }, "text, at least 2 characters."],
    [
      { type: "string", minLength: 2, maxLength: 9 },
      "text, from 2 to 9 characters.",
    ],
    [{ type: "integer", minimum: 1 }, "a whole number, at least 1."],
    [
      { type: "boolean", default: false },
      "`true` or `false`, `false` unless given.",
    ],
    [
      { type: "array", maxItems: 3, items: { enum: ["a", "b", "c"] } },
      "a list of at most 3, each `a`, `b` or `c`.",
    ],
    [
      { type: "array", minItems: 1, items: { type: "boolean" } },
      "a list of at least 1, each `true` or `false`.",
    ],
    [
      {
        type: "array",
        minItems: 1,
        maxItems: 3,
        items: { type: "boolean" },
      },
      "a list of 1 to 3, each `true` or `false`.",
    ],
    [
      {
        anyOf: [
          {
            type: "object",
            properties: {
              id: { type: "string", minLength: 1 },
              part: { type: "boolean" },
            },
            required: ["id"],
            additionalProperties: false,
          },
          { type: "object", properties: { at: { type: "boolean" } } },
        ],
      },
      "`{ id, part }` (`id`: text; `part`, if given: `true` or `false`) or `{ at }` (`at`, if given: `true` or `false`; other keys: anything).",
    ],
    [
      {
        type: "object",
        propertyNames: { type: "string" },
        additionalProperties: {},
      },
      "an object; each key takes anything.",
    ],
    [
      {
        type: "object",
        propertyNames: { type: "string" },
        additionalProperties: { type: "boolean" },
      },
      "an object; each key takes `true` or `false`.",
    ],
    [
      {
        type: "object",
        properties: { at: { type: "boolean" } },
        required: ["at"],
        additionalProperties: { type: "string", minLength: 1 },
      },
      "`{ at }` (`at`: `true` or `false`; other keys: text).",
    ],
    [
      { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      "a whole number, at least 1.",
    ],
  ])("say what an input takes: %j", (schema, words) => {
    expect(renderTools(taking(schema))).toContain(`- **\`thing\`**: ${words}`);
  });
});

describe("what the page has no words for", () => {
  it.each([
    ["another door", { ...listOf({}), door: "chat" }, /tool list of "chat"/],
    ["no tool", { door: "local", tools: [] }, /holds no tool/],
    [
      "a tool without its hints",
      listOf({ annotations: {} }),
      /`find_things` doesn't say/,
    ],
    ["a kind of input", taking({ type: "null" }), /`find_things.thing`/],
    [
      "a rule on an input",
      taking({ type: "string", pattern: "^a" }),
      /`find_things.thing` takes \(pattern\)/,
    ],
    [
      "a rule deep in a list",
      taking({ type: "array", items: { type: "string", format: "uri" } }),
      /`find_things.thing\[\]` takes \(format\)/,
    ],
    [
      "a rule on a key of a value",
      taking({
        type: "object",
        properties: { id: { type: "string", pattern: "^a" } },
      }),
      /`find_things.thing.id` takes \(pattern\)/,
    ],
    [
      "a rule on a value's other keys",
      taking({
        type: "object",
        additionalProperties: { type: "string", pattern: "^a" },
      }),
      /`find_things.thing\.\*` takes \(pattern\)/,
    ],
    [
      "a rule on the names of a value's keys",
      taking({
        type: "object",
        propertyNames: { type: "string", pattern: "^a" },
      }),
      /`find_things.thing` takes \(propertyNames\)/,
    ],
  ])("%s is refused by name", (_, list, message) => {
    expect(() => renderTools(list)).toThrow(message);
  });
});

describe("the command", () => {
  let root;
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("fails on a page left behind, writes it, and is then content", () => {
    root = mkdtempSync(join(tmpdir(), "agent-tools-docs-"));
    for (const path of [PAGE_PATH, SNAPSHOT_PATH]) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      cpSync(join(ROOT, path), join(root, path));
    }
    const list = snapshot();
    list.tools.pop();
    writeFileSync(join(root, SNAPSHOT_PATH), JSON.stringify(list));

    expect(run({ root })).toMatchObject({ code: 1 });
    expect(run({ root, write: true })).toMatchObject({ code: 0 });
    expect(run({ root })).toMatchObject({ code: 0 });
  });
});
