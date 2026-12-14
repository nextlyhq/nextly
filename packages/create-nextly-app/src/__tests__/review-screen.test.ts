/**
 * The review screen as drawn: every answer by section with "Change", the
 * email row for later, what was detected, the usage-data row, the warnings
 * for combinations that will break, and Create project, Back and Save as
 * preset. Snapshots of a Website, a Blank and a Plugin run, and of each
 * warning.
 */
import { describe, expect, it, vi } from "vitest";

import { resolvePlan, type PlanEnvironment } from "../plan";
import { planWarnings } from "../plan/warnings";
import { resolveFlow, type FlowAnswers } from "../prompts/flow";
import { guidedQuestions, planAnswersOf } from "../prompts/questions";
import { reviewModel, type ReviewModel } from "../review/model";
import { askReview } from "../review/prompt";
import { reviewFrame, reviewItems } from "../review/screen";

import { KEYS, terminal } from "./clack-recorder";

const ENV: PlanEnvironment = {
  detectedCodingTools: ["claude-code", "cursor", "codex"],
  detectedPackageManager: "pnpm",
  gitAvailable: true,
  insideGitRepository: false,
};

const QUESTIONS = guidedQuestions({ env: ENV, databaseUrl: undefined });

function plain(text: string): string {
  return text
    .replace(/\x1b\[[\d;]*m/g, "")
    .split("\n")
    .map(line => line.trimEnd())
    .join("\n");
}

/** The review for these answers, every other one on its default. */
function modelFor(
  given: FlowAnswers,
  more: Partial<Parameters<typeof reviewModel>[0]> = {}
): ReviewModel {
  const env = more.env ?? ENV;
  const { shown, answers } = resolveFlow(QUESTIONS, given);
  const plan = resolvePlan(planAnswersOf(answers), env);
  return reviewModel({
    shown,
    answers,
    plan,
    env,
    usage: { on: true },
    warnings: planWarnings(plan).map(warning => warning.message),
    ...more,
  });
}

/** The frame with the focus on Create project, where it opens. */
function frameOf(model: ReviewModel): string {
  const items = reviewItems(model);
  const create = items.findIndex(
    item => item.kind === "action" && item.action === "create"
  );
  return plain(reviewFrame(model, create));
}

describe("the review of a Website run", () => {
  it("shows every answer by section, each with Change, then the rest", () => {
    expect(frameOf(modelFor({}))).toBe(
      [
        "REVIEW",
        "◆ Check your answers before anything is created",
        "  Project",
        "    Project name                     my-nextly-site                      Change",
        "    How do you want to start?        Website                             Change",
        "  Hosting and data",
        "    Where will the site run?         Not sure yet                        Change",
        "    Database                         SQLite                              Change",
        "  Features",
        "    Features                         Page Builder, SEO, Forms            Change",
        "    Where are uploaded images kept?  This project’s folder               Change",
        "  Coding tools",
        "    Set up coding tools?             Claude Code, Cursor, Codex          Change",
        "    Add their permission rules?      Yes                                 Change",
        "  Later, in the admin",
        "    Email                            Settings → Email, with a test send",
        "  Detected",
        "    Package manager                  pnpm                                Change",
        "    Git repository                   Yes (set up in a later release)     Change",
        "    Usage data: on · change",
        "      Anonymous: never your name, code, file paths or secrets. https://nextlyhq.com/docs/telemetry",
        "",
        "  › Create project    Back    Save as preset",
        "↑↓ move · enter choose · esc Back",
      ].join("\n")
    );
  });

  it("masks the connection string's login and secret values", () => {
    const frame = frameOf(
      modelFor({
        db: "postgres",
        conn: "postgres://admin:hunter2@db.example.com:5432/app?password=x1",
      })
    );
    expect(frame).toContain(
      "    PostgreSQL connection string     postgres://•••••:•••••••@db.example.com:5432/app?•••••••••••"
    );
    for (const secret of ["admin:", "hunter2", "=x1"]) {
      expect(frame).not.toContain(secret);
    }
  });
});

describe("the review of a Blank run", () => {
  it("shows the same rows, with no feature", () => {
    const frame = frameOf(modelFor({ start: "blank" }));
    expect(frame).toContain(
      "    How do you want to start?        Blank                               Change"
    );
    expect(frame).toContain(
      "    Features                         None                                Change"
    );
    expect(frame).toContain("  Later, in the admin");
  });
});

describe("the review of a Plugin run", () => {
  it("shows the project, the coding tools and what was detected, and no email row", () => {
    expect(frameOf(modelFor({ start: "plugin" }))).toBe(
      [
        "REVIEW",
        "◆ Check your answers before anything is created",
        "  Project",
        "    Project name                 my-nextly-site                   Change",
        "    How do you want to start?    Plugin                           Change",
        "  Coding tools",
        "    Set up coding tools?         Claude Code, Cursor, Codex       Change",
        "    Add their permission rules?  Yes                              Change",
        "  Detected",
        "    Package manager              pnpm                             Change",
        "    Git repository               Yes (set up in a later release)  Change",
        "    Usage data: on · change",
        "      Anonymous: never your name, code, file paths or secrets. https://nextlyhq.com/docs/telemetry",
        "",
        "  › Create project    Back    Save as preset",
        "↑↓ move · enter choose · esc Back",
      ].join("\n")
    );
  });
});

describe("what was detected", () => {
  it("says no new repository is made inside one", () => {
    const frame = frameOf(
      modelFor({}, { env: { ...ENV, insideGitRepository: true } })
    );
    expect(frame).toMatch(
      /Git repository +No: this folder is already in a git repository +Change/
    );
  });

  it("says so when git is not installed", () => {
    const frame = frameOf(
      modelFor({}, { env: { ...ENV, gitAvailable: false } })
    );
    expect(frame).toMatch(/Git repository +No: git is not installed +Change/);
  });
});

describe("usage data", () => {
  it("says off when usage data is off for the run, and why", () => {
    const usage = {
      on: false,
      reason: "DO_NOT_TRACK",
      personSaidNo: true,
    } as const;
    expect(frameOf(modelFor({}, { usage })).split("\n")).toContain(
      "    Usage data: off (DO_NOT_TRACK is set)"
    );
  });
});

describe("the warnings", () => {
  it("shows SQLite with Vercel and the project's folder with Vercel", () => {
    const frame = frameOf(
      modelFor({ host: "vercel", db: "sqlite", images: "local" })
    );
    expect(frame).toContain(
      "  ▲ SQLite on Vercel loses data on every deploy. Pick PostgreSQL or MySQL."
    );
    expect(frame).toContain(
      "  ▲ On Vercel, images in the project folder are lost on every deploy. Pick Vercel Blob or S3."
    );
  });

  it("shows a database that already holds tables", () => {
    const { shown, answers } = resolveFlow(QUESTIONS, { db: "postgres" });
    const plan = resolvePlan(planAnswersOf(answers), ENV);
    const model = reviewModel({
      shown,
      answers,
      plan,
      env: ENV,
      usage: { on: true },
      warnings: planWarnings(plan, { existingTables: "nextly" }).map(
        warning => warning.message
      ),
    });
    expect(frameOf(model)).toContain(
      "  ▲ This database already holds a Nextly site's tables."
    );
  });

  it("shows none for a plan that will work", () => {
    expect(frameOf(modelFor({}))).not.toContain("▲");
  });
});

describe("the focus", () => {
  it("moves over each Change, the usage row's change, then the three actions", () => {
    const model = modelFor({ start: "plugin" });
    const items = reviewItems(model);
    expect(items).toEqual([
      { kind: "change", id: "name" },
      { kind: "change", id: "start" },
      { kind: "change", id: "agents" },
      { kind: "change", id: "agentRules" },
      { kind: "change", id: "packageManager" },
      { kind: "change", id: "git" },
      { kind: "change", id: "usageData" },
      { kind: "action", action: "create" },
      { kind: "action", action: "back" },
      { kind: "action", action: "save" },
    ]);
    const onDatabase = plain(reviewFrame(model, 2)).split("\n");
    expect(onDatabase).toContain(
      "  › Set up coding tools?         Claude Code, Cursor, Codex       Change"
    );
    const onUsage = plain(reviewFrame(model, 6)).split("\n");
    expect(onUsage).toContain("  › Usage data: on · change");
    const onSave = plain(reviewFrame(model, 9)).split("\n");
    expect(onSave).toContain("    Create project    Back  › Save as preset");
  });
});

describe("on a small terminal", () => {
  const SIZE = { rows: 24, columns: 80 };
  const model = () =>
    modelFor({
      db: "postgres",
      conn: "postgresql://site:pw@db.internal.example.com:5432/acme_production_site?sslmode=require",
      features: ["page-builder", "languages"],
      languages: ["en", "fr", "de", "ur"],
    });
  const lines = (focus: number) =>
    plain(reviewFrame(model(), focus, undefined, SIZE)).split("\n");

  it("fits the terminal: no line wraps and the screen is shorter than it", () => {
    const create = reviewItems(model()).findIndex(
      item => item.kind === "action" && item.action === "create"
    );
    const shown = lines(create);
    expect(shown.length).toBeLessThan(SIZE.rows);
    for (const line of shown) expect(line.length).toBeLessThan(SIZE.columns);
    expect(shown).toContain("  › Create project    Back    Save as preset");
  });

  it("keeps the focused row on screen, saying how many rows are hidden", () => {
    const shown = lines(0);
    expect(shown.length).toBeLessThan(SIZE.rows);
    expect(
      shown.some(line => /^ {2}› Project name +my-nextly-site/.test(line))
    ).toBe(true);
    expect(shown.some(line => /↓ \d+ more/.test(line))).toBe(true);
  });

  it("cuts a long value to fit, never past the width", () => {
    const shown = lines(0).join("\n");
    expect(shown).not.toContain("site:pw");
    expect(shown).toContain("…");
  });
});

describe("on a narrow terminal", () => {
  for (const columns of [50, 40]) {
    it(`fits ${columns} columns: every line shortened, none wrapped`, () => {
      const model = modelFor({ host: "vercel", db: "sqlite", images: "local" });
      for (let focus = 0; focus < reviewItems(model).length; focus++) {
        const lines = plain(
          reviewFrame(model, focus, undefined, { rows: 60, columns })
        ).split("\n");
        for (const line of lines) {
          expect(line.length, line).toBeLessThan(columns);
        }
        const all = lines.join("\n");
        // Each answer still has its Change, and every action is there.
        expect(all.match(/Change/g)).toHaveLength(10);
        for (const action of ["Create project", "Back", "Save as preset"]) {
          expect(all).toContain(action);
        }
      }
      const shown = plain(
        reviewFrame(model, 0, undefined, { rows: 60, columns })
      );
      expect(shown).toContain("…");
    });
  }
});

describe("on an output that reports no width", () => {
  it("draws to the 80 columns clack wraps to: a long value is cut, no row wrapped", async () => {
    const term = terminal({ columns: null });
    const model = modelFor({
      db: "postgres",
      conn: "postgresql://site:pw@db.internal.example.com:5432/acme_production_site?sslmode=require",
    });
    const chosen = askReview(model, { input: term.input, output: term.output });
    await vi.waitFor(() => expect(term.screen()).toContain("Create project"));
    const shown = term.screen();
    term.input.write(KEYS.ctrlC);
    await chosen;
    for (const line of shown.split("\n")) {
      expect(line.length, line).toBeLessThan(80);
    }
    // Cut where the review draws it, rather than wrapped by clack under it.
    expect(shown).not.toContain("sslmode");
    expect(shown).toContain("…");
  });
});
