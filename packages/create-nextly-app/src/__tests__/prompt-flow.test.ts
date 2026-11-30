/**
 * The guided setup's question flow, driven with real key presses through a
 * fake terminal: sections and progress, pre-selected answers, Back, Skip to
 * review, the answered lines and cancel. The questions are fixtures, one or
 * more in each section; the real questions go through the same flow.
 */
import { readdirSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import {
  INTERRUPTED_EXIT_CODE,
  createPromptFlow,
  progressLine,
  resolveFlow,
  terminalAsker,
  type AskContext,
  type CancelPlace,
  type FlowAnswers,
  type FlowQuestion,
  type FlowSection,
  type PromptFlowHooks,
} from "../prompts/flow";

import { KEYS, scripted, terminal } from "./clack-recorder";

const QUESTIONS: FlowQuestion[] = [
  {
    id: "start",
    section: "Project",
    kind: "select",
    title: "Start from",
    default: "website",
    options: [
      {
        value: "website",
        label: "Website",
        hint: "pages, a blog, header and footer",
      },
      { value: "blank", label: "Blank" },
      { value: "plugin", label: "Plugin" },
    ],
  },
  {
    id: "name",
    section: "Project",
    kind: "text",
    title: "Project name",
    default: answers => (answers.start === "plugin" ? "my-plugin" : "my-site"),
    validate: value => (value.trim() ? undefined : "Give the project a name"),
  },
  {
    id: "database",
    section: "Hosting and data",
    kind: "select",
    title: "Database",
    default: "sqlite",
    when: answers => answers.start !== "plugin",
    options: [
      { value: "sqlite", label: "SQLite", hint: "a file in the project" },
      { value: "postgres", label: "PostgreSQL" },
      { value: "mysql", label: "MySQL" },
    ],
  },
  {
    id: "features",
    section: "Features",
    kind: "multiselect",
    title: "Features",
    default: ["blog"],
    when: answers => answers.start === "website",
    options: [
      { value: "blog", label: "Blog", hint: "posts, categories and tags" },
      { value: "forms", label: "Forms" },
      { value: "languages", label: "Languages" },
    ],
  },
  {
    id: "tools",
    section: "Coding tools",
    kind: "multiselect",
    title: "Coding tools",
    default: [],
    options: [
      { value: "editor-a", label: "Editor A" },
      { value: "editor-b", label: "Editor B" },
    ],
  },
];

const WEBSITE_DEFAULTS = {
  start: "website",
  name: "my-site",
  database: "sqlite",
  features: ["blog"],
  tools: [],
};

/** A flow on a fake terminal, recording what each question started on. */
function setup(steps: Parameters<typeof scripted>[2]) {
  const term = terminal();
  const contexts: AskContext[] = [];
  const base = terminalAsker({ input: term.input, output: term.output });
  const recording = (question: FlowQuestion, context: AskContext) => {
    contexts.push(context);
    return base(question, context);
  };
  const driven = scripted(recording, term.input, steps);
  const sections: FlowSection[] = [];
  const cancels: CancelPlace[] = [];
  const hooks: PromptFlowHooks = {
    onSectionAnswered: section => sections.push(section),
    onCancel: place => cancels.push(place),
  };
  const flow = createPromptFlow(QUESTIONS, { ask: driven.ask, hooks });
  const ids = () => driven.asked.map(question => question.id);
  return { term, flow, contexts, sections, cancels, ids };
}

const enter = [KEYS.enter];

afterEach(() => {
  process.exitCode = undefined;
});

describe("the progress line", () => {
  const headers = (given: FlowAnswers) => {
    const { shown } = resolveFlow(QUESTIONS, given);
    return shown.map(
      question => `${question.id}: ${progressLine(question, shown)}`
    );
  };

  it("counts four sections for a Website run", () => {
    expect(headers({})).toEqual([
      "start: PROJECT · 1/4",
      "name: PROJECT · 1/4",
      "database: HOSTING AND DATA · 2/4",
      "features: FEATURES · 3/4",
      "tools: CODING TOOLS · 4/4",
    ]);
  });

  it("counts only the sections a Blank run shows", () => {
    expect(headers({ start: "blank" })).toEqual([
      "start: PROJECT · 1/3",
      "name: PROJECT · 1/3",
      "database: HOSTING AND DATA · 2/3",
      "tools: CODING TOOLS · 3/3",
    ]);
  });

  it("counts two sections for a Plugin run", () => {
    expect(headers({ start: "plugin" })).toEqual([
      "start: PROJECT · 1/2",
      "name: PROJECT · 1/2",
      "tools: CODING TOOLS · 2/2",
    ]);
  });

  it("is drawn above each question as the run asks it", async () => {
    const { flow, contexts } = setup([
      [KEYS.down, KEYS.down, KEYS.enter],
      enter,
      enter,
    ]);
    await flow.run();
    expect(contexts.map(context => context.progress)).toEqual([
      "PROJECT · 1/4",
      "PROJECT · 1/2",
      "CODING TOOLS · 2/2",
    ]);
  });
});

describe("pre-selected answers", () => {
  it("returns every default when Enter is pressed at every question", async () => {
    const { flow, ids } = setup([enter, enter, enter, enter, enter]);
    const result = await flow.run();
    expect(ids()).toEqual(["start", "name", "database", "features", "tools"]);
    expect(result).toMatchObject({
      status: "review",
      skipped: false,
      answers: WEBSITE_DEFAULTS,
    });
  });
});

describe("Back", () => {
  it("goes back across sections with every answer kept", async () => {
    const { term, flow, contexts, ids, sections } = setup([
      enter, // Start from: Website
      ["2", KEYS.enter], // Project name: my-site2
      [KEYS.down, KEYS.enter], // Database: PostgreSQL
      [KEYS.shiftTab], // Features → back to Database
      () => {
        // Back left one answered line per answered question, no more.
        expect(term.screen()).toMatch(
          /^◇ Start from · Website\n◇ Project name · my-site2\nHOSTING AND DATA · 2\/4\n◆ Database\n {2}○ SQLite/
        );
        return [KEYS.shiftTab]; // Database → back to Project name
      },
      enter, // Project name, kept
      enter, // Database, kept
      [KEYS.space, KEYS.enter], // Features: Blog unticked
      enter,
    ]);
    const result = await flow.run();
    expect(ids()).toEqual([
      "start",
      "name",
      "database",
      "features",
      "database",
      "name",
      "database",
      "features",
      "tools",
    ]);
    // Each question came back on the answer given before.
    expect(contexts[4]?.value).toBe("postgres");
    expect(contexts[5]?.value).toBe("my-site2");
    expect(result).toMatchObject({
      status: "review",
      answers: {
        ...WEBSITE_DEFAULTS,
        name: "my-site2",
        database: "postgres",
        features: [],
      },
    });
    // Each section reported once, though Project and Hosting were crossed twice.
    expect(sections).toEqual([
      "Project",
      "Hosting and data",
      "Features",
      "Coding tools",
    ]);
  });

  it("is not offered on the first question, and is named on the others", async () => {
    const footers: string[] = [];
    const footer = () => footers.push(screenOf().split("\n").at(-1) ?? "");
    const { term, flow, ids } = setup([
      () => {
        footer();
        return [KEYS.shiftTab, KEYS.enter]; // Back does nothing here
      },
      () => {
        footer();
        return [KEYS.ctrlC];
      },
    ]);
    const screenOf = () => term.screen();
    await flow.run();
    expect(ids()).toEqual(["start", "name"]);
    expect(footers).toEqual([
      "enter Continue · tab Skip to review",
      "enter Continue · shift+tab Back · tab Skip to review",
    ]);
  });
});

describe("Skip to review", () => {
  it("from the first question keeps the defaults for the rest and opens the review", async () => {
    const { flow, ids, sections } = setup([[KEYS.tab]]);
    const result = await flow.run();
    expect(ids()).toEqual(["start"]);
    expect(result).toEqual({
      status: "review",
      skipped: true,
      answers: WEBSITE_DEFAULTS,
      shown: QUESTIONS,
    });
    expect(sections).toEqual([]);
  });

  it("keeps the answer being changed, and fills what that answer shows", async () => {
    const { flow } = setup([[KEYS.down, KEYS.tab]]);
    const result = await flow.run();
    expect(result).toMatchObject({
      status: "review",
      skipped: true,
      answers: {
        start: "blank",
        name: "my-site",
        database: "sqlite",
        tools: [],
      },
    });
    expect(result.status === "review" && result.shown.map(q => q.id)).toEqual([
      "start",
      "name",
      "database",
      "tools",
    ]);
  });

  it("waits while a typed answer can't be used, saying why", async () => {
    let shown = "";
    const { term, flow } = setup([
      enter,
      // Erase "my-site", then try to skip: refused, so no new question.
      [...Array(7).fill(KEYS.backspace), KEYS.tab],
    ]);
    const run = flow.run();
    setTimeout(() => {
      shown = term.screen();
      term.input.write("x");
      term.input.write(KEYS.tab);
    }, 50);
    const result = await run;
    expect(shown).toContain("▲ Give the project a name");
    expect(result).toMatchObject({ status: "review", answers: { name: "x" } });
  });
});

describe("the answered lines", () => {
  it("keep one line per answered question above the one being asked", async () => {
    let midway = "";
    const { term, flow } = setup([
      enter,
      enter,
      enter,
      () => {
        midway = term.screen();
        return [KEYS.ctrlC];
      },
    ]);
    await flow.run();
    expect(midway).toBe(
      [
        "◇ Start from · Website",
        "◇ Project name · my-site",
        "◇ Database · SQLite",
        "FEATURES · 3/4",
        "◆ Features",
        "› [x] Blog  posts, categories and tags",
        "  [ ] Forms",
        "  [ ] Languages",
        "enter Continue · shift+tab Back · tab Skip to review",
      ].join("\n")
    );
  });
});

describe("cancel", () => {
  const files = () => readdirSync(process.cwd()).sort();

  it("at a question writes nothing, exits interrupted and calls each hook as due", async () => {
    const before = files();
    const { term, flow, sections, cancels } = setup([
      enter,
      enter,
      [KEYS.ctrlC],
    ]);
    const result = await flow.run();
    expect(result).toEqual({ status: "cancelled" });
    expect(process.exitCode).toBe(INTERRUPTED_EXIT_CODE);
    expect(INTERRUPTED_EXIT_CODE).toBe(130);
    expect(cancels).toEqual([
      { at: "question", question: "database", section: "Hosting and data" },
    ]);
    // The one section finished before the cancel, reported once.
    expect(sections).toEqual(["Project"]);
    expect(files()).toEqual(before);
    expect(term.screen().split("\n").at(-1)).toBe("■ Database");
  });

  it("at the review writes nothing, exits interrupted and calls the cancel hook once", async () => {
    const before = files();
    const { flow, sections, cancels } = setup([
      enter,
      enter,
      enter,
      enter,
      enter,
    ]);
    const result = await flow.run();
    expect(result.status).toBe("review");
    expect(process.exitCode).toBeUndefined();

    expect(flow.cancel({ at: "review" })).toEqual({ status: "cancelled" });
    flow.cancel({ at: "review" });

    expect(process.exitCode).toBe(INTERRUPTED_EXIT_CODE);
    expect(cancels).toEqual([{ at: "review" }]);
    expect(sections).toEqual([
      "Project",
      "Hosting and data",
      "Features",
      "Coding tools",
    ]);
    expect(files()).toEqual(before);
  });
});
