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

describe("filtering by typing", () => {
  it("narrows the list to what was typed and ticks with space", async () => {
    const { result } = await answer([
      ...type("fren"),
      KEYS.down,
      KEYS.space,
      KEYS.enter,
    ]);
    expect(result).toMatchObject({
      status: "review",
      answers: { languages: ["en", "fr"] },
    });
  });

  it("finds a language by its own name or its code", async () => {
    const byOwnName = await answer([
      ...type("deutsch"),
      KEYS.down,
      KEYS.space,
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
    let shown = "";
    const term = terminal();
    const driven = scripted(
      terminalAsker({ input: term.input, output: term.output }),
      term.input,
      [
        () => {
          setTimeout(() => {
            shown = term.screen();
            term.input.write(KEYS.enter);
          }, 50);
          return type("urdu");
        },
      ]
    );
    await createPromptFlow(QUESTIONS, { ask: driven.ask }).run({
      fixed: OTHERS,
    });
    const lines = shown.split("\n");
    expect(lines).toContain("  Filter: urdu");
    expect(lines).toContain("› [ ] Urdu  اردو · ur");
    expect(lines.filter(line => line.includes("[ ]"))).toHaveLength(1);
  });

  it("keeps a space in the filter while typing a name, rather than ticking", async () => {
    const { result } = await answer([...type("scottish gaelic"), KEYS.enter]);
    expect(result).toMatchObject({ answers: { languages: ["en"] } });
  });
});

describe("English", () => {
  it("can't be unticked", async () => {
    const { result } = await answer([
      KEYS.space,
      KEYS.down,
      KEYS.up,
      KEYS.space,
      KEYS.enter,
    ]);
    expect(result).toMatchObject({ answers: { languages: ["en"] } });
  });

  it("stays first, the others in the order they were ticked", async () => {
    const { result, screen } = await answer([
      ...type("urdu"),
      KEYS.down,
      KEYS.space,
      ...Array.from({ length: 4 }, () => KEYS.backspace),
      ...type("arabic"),
      KEYS.down,
      KEYS.space,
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
      [[..."pt-br", KEYS.down, KEYS.space, KEYS.enter]]
    );
    const result = await createPromptFlow(questions, { ask: driven.ask }).run({
      fixed: OTHERS,
      given: { languages: ["en", "pt-BR"] },
    });
    expect(result).toMatchObject({ answers: { languages: ["en"] } });
  });
});
