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
function setup(
  steps: Parameters<typeof scripted>[2],
  options: { columns?: number | null; questions?: FlowQuestion[] } = {}
) {
  const term = terminal(options);
  const contexts: AskContext[] = [];
  const base = terminalAsker({ input: term.input, output: term.output });
  const recording = (question: FlowQuestion, context: AskContext) => {
    contexts.push(context);
    return base(question, context);
  };
  const driven = scripted(recording, term.input, steps);
  const sections: FlowSection[] = [];
  const sectionAnswers: FlowAnswers[] = [];
  const cancels: CancelPlace[] = [];
  const hooks: PromptFlowHooks = {
    onSectionAnswered: (section, answers) => {
      sections.push(section);
      sectionAnswers.push(answers);
    },
    onCancel: place => cancels.push(place),
  };
  const flow = createPromptFlow(options.questions ?? QUESTIONS, {
    ask: driven.ask,
    hooks,
  });
  const ids = () => driven.asked.map(question => question.id);
  return { term, flow, contexts, sections, sectionAnswers, cancels, ids };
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
      [KEYS.esc], // Features → back to Database
      () => {
        // Back left one answered line per answered question, no more.
        expect(term.screen()).toMatch(
          /^◇ Start from · Website\n◇ Project name · my-site2\nHOSTING AND DATA · 2\/4\n◆ Database\n {2}○ SQLite/
        );
        return [KEYS.esc]; // Database → back to Project name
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
        return [KEYS.esc, KEYS.enter]; // Esc does nothing here, nor cancels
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
      "enter Continue · esc Back · tab Skip to review",
    ]);
  });
});

describe("Esc", () => {
  it("goes back from a typed answer, keeping it as typed, and never cancels", async () => {
    const { flow, ids, contexts, cancels } = setup([
      enter, // Start from: Website
      ["2", KEYS.esc], // Project name: my-site2, then Back
      enter, // Start from, kept
      enter, // Project name, kept as typed
      [KEYS.tab],
    ]);
    const result = await flow.run();
    expect(ids()).toEqual(["start", "name", "start", "name", "database"]);
    expect(contexts[3]?.value).toBe("my-site2");
    expect(result).toMatchObject({
      status: "review",
      answers: { name: "my-site2" },
    });
    expect(cancels).toEqual([]);
    expect(process.exitCode).toBeUndefined();
  });

  it("does nothing on the first question: it doesn't cancel", async () => {
    const { flow, ids, cancels } = setup([[KEYS.esc, KEYS.esc, KEYS.tab]]);
    const result = await flow.run();
    expect(ids()).toEqual(["start"]);
    expect(result.status).toBe("review");
    expect(cancels).toEqual([]);
    expect(process.exitCode).toBeUndefined();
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
        "enter Continue · esc Back · tab Skip to review",
      ].join("\n")
    );
  });
});

describe("after Back and Skip", () => {
  it("doesn't open the review with a typed answer that can't be used", async () => {
    const { flow, ids } = setup([
      enter,
      // Erase the name, then go back: Back takes the answer as it stands.
      [...Array(7).fill(KEYS.backspace), KEYS.esc],
      [KEYS.tab], // Skip from Start from, with the name still empty
      ["x", KEYS.tab], // brought to the name, fixed, then Skip again
    ]);
    const result = await flow.run();
    expect(ids()).toEqual(["start", "name", "start", "name"]);
    expect(result).toMatchObject({ status: "review", answers: { name: "x" } });
  });

  it("keeps a taken default following the answers before it", async () => {
    const { flow, contexts } = setup([
      enter, // Start from: Website
      enter, // Project name: the default, my-site
      [KEYS.esc], // Database → back to Project name
      [KEYS.esc], // → back to Start from
      [KEYS.down, KEYS.down, KEYS.enter], // Start from: Plugin
      enter, // Project name: now the plugin's default
      enter,
    ]);
    const result = await flow.run();
    expect(contexts[5]?.value).toBe("my-plugin");
    expect(result).toMatchObject({
      status: "review",
      answers: { name: "my-plugin" },
    });
  });

  it("keeps a changed answer even when the answers before it change", async () => {
    const { flow } = setup([
      enter,
      ["2", KEYS.enter], // Project name: my-site2
      [KEYS.esc],
      [KEYS.esc],
      [KEYS.down, KEYS.down, KEYS.enter], // Start from: Plugin
      enter,
      enter,
    ]);
    const result = await flow.run();
    expect(result).toMatchObject({
      status: "review",
      answers: { name: "my-site2" },
    });
  });

  it("fits each answered line in the terminal's width, so Back clears it whole", async () => {
    let afterBack = "";
    let atTools = "";
    const { term, flow } = setup(
      [
        enter,
        enter,
        enter,
        [KEYS.down, KEYS.space, KEYS.down, KEYS.space, KEYS.enter], // all three features
        () => {
          atTools = term.screen();
          return [KEYS.esc]; // Coding tools → back to Features
        },
        () => {
          afterBack = term.screen();
          return [KEYS.ctrlC];
        },
      ],
      { columns: 30 }
    );
    await flow.run();
    const answered = afterBack.split("\n").filter(line => line.startsWith("◇"));
    expect(answered).toHaveLength(3);
    const lines = atTools.split("\n").filter(line => line.startsWith("◇"));
    expect(lines).toHaveLength(4);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(29);
    // The long one is cut, not dropped.
    expect(lines[3]).toMatch(/^◇ Features · Blog, .*…$/);
    expect(afterBack).not.toContain("Languages\n◆");
  });

  it("fits an answered line in the 80 columns clack draws to where the output reports no width", async () => {
    let atDatabase = "";
    let afterBack = "";
    const { term, flow } = setup(
      [
        enter,
        ["x".repeat(90), KEYS.enter], // Project name: my-site and 90 x's
        () => {
          atDatabase = term.screen();
          return [KEYS.esc]; // Database → back to Project name
        },
        () => {
          afterBack = term.screen();
          return [KEYS.ctrlC];
        },
      ],
      { columns: null }
    );
    await flow.run();
    const answered = atDatabase
      .split("\n")
      .filter(line => line.startsWith("◇"));
    expect(answered).toHaveLength(2);
    expect(answered[1]).toMatch(/^◇ Project name · my-sitex+…$/);
    for (const line of answered) expect(line.length).toBeLessThanOrEqual(79);
    // Back erased the answered line whole: nothing of it is left above the
    // question it reopened.
    const reopened = afterBack.split("\n");
    const start = reopened.findIndex(line => line.startsWith("◇ Start from"));
    expect(reopened[start + 1]).not.toMatch(/^x+…?$/);
  });

  it("clears only what it drew when it starts part-way", async () => {
    let afterBack = "";
    const { term, flow } = setup([
      [KEYS.esc], // Database, the first question this run asks → Project name
      () => {
        afterBack = term.screen();
        return [KEYS.ctrlC];
      },
    ]);
    term.output.write("Review\n");
    await flow.run({
      given: { start: "website", name: "my-site" },
      startAt: "database",
    });
    expect(afterBack.split("\n")[0]).toBe("Review");
  });
});

describe("the section hook", () => {
  it("gets only the answers up to the section it reports", async () => {
    const { flow, sectionAnswers } = setup([enter, enter, [KEYS.ctrlC]]);
    await flow.run();
    expect(sectionAnswers).toEqual([{ start: "website", name: "my-site" }]);
  });
});

describe("after Skip jumps ahead", () => {
  // A last question whose default can't be used, so Skip from earlier
  // jumps past the questions between.
  const WITH_REQUIRED_LAST: FlowQuestion[] = [
    ...QUESTIONS,
    {
      id: "domain",
      section: "Coding tools",
      kind: "text",
      title: "Domain",
      default: "",
      validate: value => (value ? undefined : "Give a domain"),
    },
  ];

  it("keeps the answered lines above a question it jumped past", async () => {
    let atTools = "";
    const { term, flow, ids } = setup(
      [
        enter,
        enter,
        enter,
        [KEYS.tab], // Skip from Features: Domain can't be used, so to Domain
        [KEYS.esc], // Back from Domain to Coding tools
        () => {
          atTools = term.screen();
          return [KEYS.ctrlC];
        },
      ],
      { questions: WITH_REQUIRED_LAST }
    );
    await flow.run();
    expect(ids()).toEqual([
      "start",
      "name",
      "database",
      "features",
      "domain",
      "tools",
    ]);
    expect(atTools.split("\n").filter(line => line.startsWith("◇"))).toEqual([
      "◇ Start from · Website",
      "◇ Project name · my-site",
      "◇ Database · SQLite",
    ]);
  });

  it("clears the lines below a question it jumps back to", async () => {
    let atName = "";
    const { term, flow, ids } = setup([
      enter, // Database
      [KEYS.tab], // Skip from Features: the empty name, earlier, can't be used
      () => {
        atName = term.screen();
        return [KEYS.ctrlC];
      },
    ]);
    await flow.run({
      given: { start: "website", name: "" },
      startAt: "database",
    });
    expect(ids()).toEqual(["database", "features", "name"]);
    expect(atName).not.toContain("◇ Database");
    expect(atName).toContain("▲ Give the project a name");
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
