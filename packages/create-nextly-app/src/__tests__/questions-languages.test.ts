/**
 * "Which languages?": English is the main language and always ticked, and
 * every other language is on the list, found by typing part of its name,
 * its own name or its code. Driven with real key presses on a fake terminal.
 */
import { afterEach, describe, expect, it } from "vitest";

import { createPromptFlow, terminalAsker } from "../prompts/flow";
import { matchesFilter } from "../prompts/flow/filter-prompt";
import { guidedQuestions } from "../prompts/questions";
import { languageOptions } from "../prompts/languages";
import type { PlanEnvironment } from "../plan";

import { KEYS, scripted, terminal } from "./clack-recorder";

const ENV: PlanEnvironment = {
  detectedCodingTools: [],
  detectedPackageManager: "npm",
  gitAvailable: false,
  insideGitRepository: false,
};

const QUESTIONS = guidedQuestions({ env: ENV, databaseUrl: undefined });

// Every other answer given, so the languages question is the one asked.
const OTHERS = {
  name: "my-site",
  start: "website",
  host: "unsure",
  db: "sqlite",
  features: ["languages"],
  images: "local",
  agents: [],
};

afterEach(() => {
  process.exitCode = undefined;
});

/** Asks the languages question alone, with these key presses. */
async function answer(keys: string[]) {
  const term = terminal();
  const driven = scripted(
    terminalAsker({ input: term.input, output: term.output }),
    term.input,
    [keys]
  );
  const flow = createPromptFlow(QUESTIONS, { ask: driven.ask });
  const result = await flow.run({ fixed: OTHERS });
  return { result, screen: term.screen() };
}

const type = (text: string) => [...text];

describe("the language list", () => {
  const options = languageOptions();

  it("starts with English, the main language, then the rest from A to Z", () => {
    expect(options[0]).toEqual({
      value: "en",
      label: "English",
      hint: "the main language",
    });
    const rest = options.slice(1).map(option => option.label);
    expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b, "en")));
  });

  it("holds every ISO 639-1 language the runtime can name, more than the six drawn", () => {
    expect(options.length).toBeGreaterThan(150);
    const codes = options.map(option => option.value);
    for (const code of ["ur", "ar", "fr", "es", "de", "zh", "ja", "sw"]) {
      expect(codes).toContain(code);
    }
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("names each language in English, with its own name and code as the hint", () => {
    expect(options.find(option => option.value === "fr")).toEqual({
      value: "fr",
      label: "French",
      hint: "Français · fr",
    });
  });
});

/**
 * Answers with these keys, keeping what the screen showed after each key
 * group in `seen`: a step's keys are pressed, then the screen is read.
 */
async function answerSeeing(groups: string[][]) {
  const term = terminal();
  const seen: string[] = [];
  const driven = scripted(
    terminalAsker({ input: term.input, output: term.output }),
    term.input,
    [
      () => {
        void (async () => {
          for (const group of groups) {
            for (const key of group) {
              term.input.write(key);
              await new Promise(r => setTimeout(r, 5));
            }
            await new Promise(r => setTimeout(r, 30));
            seen.push(term.screen());
          }
        })();
        return [];
      },
    ]
  );
  const result = await createPromptFlow(QUESTIONS, { ask: driven.ask }).run({
    fixed: OTHERS,
  });
  return { result, seen };
}

describe("filtering by typing", () => {
  it("Enter ticks the highlighted match and clears the filter; Enter again confirms", async () => {
    const { result, seen } = await answerSeeing([
      type("fren"),
      [KEYS.enter],
      [KEYS.enter],
    ]);
    expect(seen[0]).toContain("› [ ] French  Français · fr");
    // Ticked, the filter cleared, the list whole again, still open.
    expect(seen[1]).toContain("  Ticked: English, French");
    expect(seen[1]).toContain("  Filter: type a language's name or code");
    expect(seen[1]).toContain("◆ Which languages?");
    expect(result).toMatchObject({
      status: "review",
      answers: { languages: ["en", "fr"] },
    });
  });

  it("finds a language by its own name or its code", async () => {
    const byOwnName = await answer([
      ...type("deutsch"),
      KEYS.enter,
      KEYS.enter,
    ]);
    expect(byOwnName.result).toMatchObject({
      answers: { languages: ["en", "de"] },
    });
    const urdu = languageOptions().find(option => option.value === "ur");
    expect(urdu && matchesFilter(urdu, "UR")).toBe(true);
    expect(urdu && matchesFilter(urdu, "fr")).toBe(false);
  });

  it("shows only the matching languages while a filter is typed", async () => {
    const { seen } = await answerSeeing([
      type("urdu"),
      [KEYS.enter],
      [KEYS.enter],
    ]);
    const lines = (seen[0] ?? "").split("\n");
    expect(lines).toContain("  Filter: urdu");
    expect(lines).toContain("› [ ] Urdu  اردو · ur");
    expect(lines.filter(line => line.includes("[ ]"))).toHaveLength(1);
  });

  it("Space ticks or unticks the highlighted row, and is never typed into the filter", async () => {
    const { result, seen } = await answerSeeing([
      // "scottish" highlights Scottish Gaelic: Space ticks it.
      [...type("scottish"), KEYS.space],
      // Space again unticks it, then once more ticks it.
      [KEYS.space],
      [KEYS.space],
      [...Array.from({ length: 8 }, () => KEYS.backspace), KEYS.enter],
    ]);
    expect(seen[0]).toContain("  Filter: scottish");
    expect(seen[0]).toContain("› [x] Scottish Gaelic");
    expect(seen[1]).toContain("› [ ] Scottish Gaelic");
    expect(result).toMatchObject({ answers: { languages: ["en", "gd"] } });
  });
});

describe("English", () => {
  it("can't be unticked", async () => {
    const { result, seen } = await answerSeeing([
      [KEYS.space],
      [...type("french"), KEYS.enter],
      [KEYS.enter],
    ]);
    expect(seen[0]).toContain("› [x] English  the main language");
    expect(result).toMatchObject({ answers: { languages: ["en", "fr"] } });
  });

  it("alone is refused in place, saying what to do", async () => {
    const { result, seen } = await answerSeeing([
      [KEYS.enter],
      [KEYS.tab],
      [...type("french"), KEYS.enter],
      [KEYS.enter],
    ]);
    // Enter, then Skip to review, each refused with the question still open.
    for (const screen of seen.slice(0, 2)) {
      expect(screen).toContain("◆ Which languages?");
      expect(screen).toContain(
        "▲ Pick at least one more language, or go Back."
      );
    }
    expect(result).toMatchObject({ answers: { languages: ["en", "fr"] } });
  });

  it("stays first, the others in the order they were ticked", async () => {
    const { result, screen } = await answer([
      ...type("urdu"),
      KEYS.enter,
      ...type("arabic"),
      KEYS.enter,
      KEYS.enter,
    ]);
    expect(result).toMatchObject({
      answers: { languages: ["en", "ur", "ar"] },
    });
    expect(screen.split("\n").at(-1)).toBe(
      "◇ Which languages? · English, Urdu, Arabic"
    );
  });
});

describe("a language given by flag that is not on the list", () => {
  it("is on the list, ticked, so it can be unticked", async () => {
    const questions = guidedQuestions({
      env: ENV,
      databaseUrl: undefined,
      languages: ["en", "pt-BR"],
    });
    const term = terminal();
    const driven = scripted(
      terminalAsker({ input: term.input, output: term.output }),
      term.input,
      [
        [
          // Untick pt-BR, then tick French in its place.
          ..."pt-br",
          KEYS.space,
          ...Array.from({ length: 5 }, () => KEYS.backspace),
          ...type("french"),
          KEYS.enter,
          KEYS.enter,
        ],
      ]
    );
    const result = await createPromptFlow(questions, { ask: driven.ask }).run({
      fixed: OTHERS,
      given: { languages: ["en", "pt-BR"] },
    });
    expect(result).toMatchObject({ answers: { languages: ["en", "fr"] } });
  });
});
