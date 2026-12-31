/**
 * The guided setup's questions, as a person sees each one: its section and
 * place, its words, its answers with their hints, the note under it and the
 * answer it starts on. One frame for each question of a Website run, then
 * what changes for Blank, Plugin and each "where it runs" answer, and that
 * no other question is ever asked.
 */
import { describe, expect, it } from "vitest";

import {
  progressLine,
  resolveFlow,
  type FlowAnswers,
  type FlowQuestion,
} from "../prompts/flow";
import { questionFrame } from "../prompts/flow/render";
import { maskConnectionString } from "../prompts/connection-question";
import { guidedQuestions } from "../prompts/questions";
import type { PlanEnvironment } from "../plan";

const ENV: PlanEnvironment = {
  detectedCodingTools: ["claude-code", "cursor", "codex"],
  detectedPackageManager: "pnpm",
  gitAvailable: true,
  insideGitRepository: false,
};

const QUESTIONS = guidedQuestions({ env: ENV, databaseUrl: undefined });

/** Text without colour, each line's trailing spaces dropped. */
function plain(text: string): string {
  return text
    .replace(/\x1b\[[\d;]*m/g, "")
    .split("\n")
    .map(line => line.trimEnd())
    .join("\n");
}

/** Every question the run shows, given these answers, drawn on its default. */
function frames(given: FlowAnswers): Record<string, string> {
  const { shown, answers } = resolveFlow(QUESTIONS, given);
  return Object.fromEntries(
    shown.map((question, index) => [
      question.id,
      plain(
        questionFrame(question, {
          progress: progressLine(question, shown),
          first: index === 0,
          answers,
          state: {
            value: answers[question.id] as string,
            cursor: 0,
          },
        })
      ),
    ])
  );
}

const ids = (given: FlowAnswers) =>
  resolveFlow(QUESTIONS, given).shown.map(
    (question: FlowQuestion) => question.id
  );

describe("a Website run", () => {
  const shown = frames({});

  it("asks the ten questions in the prototype's order and no other", () => {
    expect(Object.keys(shown)).toEqual([
      "name",
      "start",
      "host",
      "db",
      "features",
      "images",
      "agents",
      "agentRules",
    ]);
    // The connection string and the languages wait for their answers.
    expect(ids({ db: "postgres", features: ["languages"] })).toEqual([
      "name",
      "start",
      "host",
      "db",
      "conn",
      "features",
      "languages",
      "images",
      "agents",
      "agentRules",
    ]);
  });

  it("starts with the project name, my-nextly-site filled in", () => {
    expect(shown.name).toBe(
      [
        "PROJECT · 1/4",
        "◆ Project name",
        "  my-nextly-site",
        "enter Continue · tab Skip to review",
      ].join("\n")
    );
  });

  it("asks how to start, Website pre-selected", () => {
    expect(shown.start).toBe(
      [
        "PROJECT · 1/4",
        "◆ How do you want to start?",
        "› ● Website  pages you design visually, with Page Builder, SEO and forms",
        "  ○ Blank  just the CMS; you build the front end in code",
        "  ○ Plugin  build a plugin for Nextly",
        "enter Continue · esc Back · tab Skip to review",
      ].join("\n")
    );
  });

  it("asks where the site will run, Not sure yet pre-selected", () => {
    expect(shown.host).toBe(
      [
        "HOSTING AND DATA · 2/4",
        "◆ Where will the site run?",
        "› ● Not sure yet  you can deploy anywhere later",
        "  ○ Vercel",
        "  ○ My own server or Docker",
        "enter Continue · esc Back · tab Skip to review",
      ].join("\n")
    );
  });

  it("asks for the database, SQLite pre-selected with its one wording", () => {
    expect(shown.db).toBe(
      [
        "HOSTING AND DATA · 2/4",
        "◆ Database",
        "› ● SQLite  works on your own computer and on a single server; on Vercel and similar hosts, use PostgreSQL or MySQL",
        "  ○ PostgreSQL",
        "  ○ MySQL",
        "enter Continue · esc Back · tab Skip to review",
      ].join("\n")
    );
  });

  it("asks for the features, the Website's three ticked", () => {
    expect(shown.features).toBe(
      [
        "FEATURES · 3/4",
        "◆ Features",
        "  Anything you leave out can be added later with one command: nextly plugins add.",
        "› [x] Page Builder  design pages visually",
        "  [x] SEO  titles, sitemaps and redirects",
        "  [x] Forms  contact and sign-up forms",
        "  [ ] More than one language  translate your content",
        "enter Continue · esc Back · tab Skip to review",
      ].join("\n")
    );
  });

  it("asks where uploaded images are kept, the project's folder pre-selected", () => {
    expect(shown.images).toBe(
      [
        "FEATURES · 3/4",
        "◆ Where are uploaded images kept?",
        "› ● This project’s folder",
        "  ○ Vercel Blob",
        "  ○ Amazon S3",
        "  ○ Decide later  kept in the project folder for now",
        "enter Continue · esc Back · tab Skip to review",
      ].join("\n")
    );
  });

  it("asks which coding tools to set up, the ones found ticked", () => {
    expect(shown.agents).toBe(
      [
        "CODING TOOLS · 4/4",
        "◆ Set up coding tools?",
        "› [x] Claude Code",
        "  [x] Grok Build  formerly Cursor",
        "  [x] Codex",
        "enter Continue · esc Back · tab Skip to review",
      ].join("\n")
    );
  });

  it("asks whether to add their permission rules, Yes pre-selected", () => {
    expect(shown.agentRules).toBe(
      [
        "CODING TOOLS · 4/4",
        "◆ Add their permission rules?",
        "  Reading commands run without asking; risky commands on a live site always ask first.",
        "› ● Yes  recommended",
        "  ○ No",
        "enter Continue · esc Back · tab Skip to review",
      ].join("\n")
    );
  });

  it("asks the languages only once More than one language is ticked", () => {
    const languages = frames({
      features: ["page-builder", "languages"],
    }).languages;
    expect(languages.split("\n").slice(0, 4)).toEqual([
      "FEATURES · 3/4",
      "◆ Which languages?",
      "  Filter: type a language's name or code",
      "› [x] English  the main language",
    ]);
  });
});

describe("the connection string", () => {
  it("is asked for PostgreSQL with a local address for the project", () => {
    const shown = frames({ name: "acme-site", db: "postgres" });
    expect(shown.conn).toBe(
      [
        "HOSTING AND DATA · 2/4",
        "◆ PostgreSQL connection string",
        "  postgres://localhost:5432/acme_site",
        "  Continue tests the connection before anything is created.",
        "enter Continue · esc Back · tab Skip to review",
      ].join("\n")
    );
  });

  it("is asked for MySQL, its user masked like any other", () => {
    const shown = frames({ db: "mysql" });
    expect(shown.conn.split("\n").slice(1, 3)).toEqual([
      "◆ MySQL connection string",
      "  mysql://••••@localhost:3306/my_nextly_site",
    ]);
  });

  it("never shows a user name, password or query value, even part-typed", () => {
    const typed =
      "postgresql://site_user:pw@db.example.com:5432/app?password=x";
    for (let length = 1; length <= typed.length; length++) {
      const shown = maskConnectionString(typed.slice(0, length), true);
      expect(shown).toHaveLength(length);
      expect(shown).not.toMatch(/site|_user|pw@|=x/);
    }
    expect(maskConnectionString(typed)).toBe(
      "postgresql://•••••••••:••@db.example.com:5432/app?••••••••••"
    );
    // A host and port with no login show once submitted.
    expect(maskConnectionString("postgres://localhost:5432/app")).toBe(
      "postgres://localhost:5432/app"
    );
  });

  it("masks a one-letter secret where it stands, and leaves the same letter inside the host shown", () => {
    // The user name, the password and the query value are all "x"; so is the
    // host's first letter, which is part of a longer word and not a secret.
    expect(
      maskConnectionString("postgres://x:x@xhost.example.com/app?password=x")
    ).toBe("postgres://•:•@xhost.example.com/app?••••••••••");
  });

  it("masks everything after the scheme while its :// is broken mid-edit", () => {
    for (const text of [
      "postgres//alice:secret@localhost/app",
      "postgres:/alice:secret@localhost/app",
      "alice:secret@localhost/app",
    ]) {
      for (const typing of [true, false]) {
        const shown = maskConnectionString(text, typing);
        expect(shown).toHaveLength(text.length);
        expect(shown).not.toMatch(/alice|secret/);
      }
    }
  });

  it("masks a password holding a slash, and a login with no host yet", () => {
    for (const typing of [true, false]) {
      const slash = maskConnectionString(
        "postgres://alice:pa/ss@db/app",
        typing
      );
      expect(slash).not.toMatch(/alice|pa\/ss/);
      if (!typing) expect(slash).toContain("@db/app");
      const unfinished = maskConnectionString("postgres://user:secret", typing);
      expect(unfinished).not.toMatch(/user|secret/);
      // Its "@" deleted mid-edit, the login runs into the host.
      const noAt = maskConnectionString(
        "postgres://alice:secretlocalhost/app",
        typing
      );
      expect(noAt).not.toMatch(/alice|secret/);
    }
    // A host and port, finished or not, still read as typed once submitted.
    expect(maskConnectionString("postgres://localhost:5432")).toBe(
      "postgres://localhost:5432"
    );
  });

  it("masks a password holding a question mark", () => {
    for (const typing of [true, false]) {
      const shown = maskConnectionString(
        "postgres://alice:sec?ret@localhost/app",
        typing
      );
      expect(shown).toHaveLength(
        "postgres://alice:sec?ret@localhost/app".length
      );
      expect(shown).not.toMatch(/alice|sec|ret/);
    }
  });

  it("masks a login holding a character outside the basic plane", () => {
    const text = "postgres://user😀:secret@localhost/app";
    for (const typing of [true, false]) {
      const shown = maskConnectionString(text, typing);
      expect(shown).toHaveLength(text.length);
      // Everything between "://" and the host's "@" is masked.
      const login = shown.slice("postgres://".length, shown.lastIndexOf("@"));
      expect(login).toMatch(/^[•:]+$/);
      if (!typing) expect(shown.endsWith("@localhost/app")).toBe(true);
    }
  });

  it("masks a login whose password holds a slash before its @ is typed", () => {
    const typed = "postgres://alice:sec/ret@db/app";
    // Every frame while it is typed: before its "@", all of it is masked;
    // after, the login is.
    const at = typed.indexOf("@");
    for (let length = "postgres://a".length; length <= typed.length; length++) {
      const shown = maskConnectionString(typed.slice(0, length), true);
      const masked = shown.slice("postgres://".length, Math.min(length, at));
      expect(masked, typed.slice(0, length)).toMatch(/^[•:]+$/);
    }
    // Submitted with or without its host.
    for (const text of ["postgres://alice:sec/ret", typed]) {
      const shown = maskConnectionString(text);
      const end = text.includes("@") ? at : text.length;
      expect(shown.slice("postgres://".length, end), text).toMatch(/^[•:]+$/);
    }
    // A host, a port and a database name, with no login, show once submitted.
    expect(maskConnectionString("postgres://localhost:5432/app")).toBe(
      "postgres://localhost:5432/app"
    );
  });

  it("masks a login whose password holds an @ in every frame while it is typed", () => {
    const typed = "postgres://alice:sec@ret@localhost/app";
    const login = typed.lastIndexOf("@");
    for (let length = "postgres://a".length; length <= typed.length; length++) {
      const shown = maskConnectionString(typed.slice(0, length), true);
      const masked = shown.slice("postgres://".length, Math.min(length, login));
      expect(masked, typed.slice(0, length)).toMatch(/^[•:@]*$/);
      expect(masked, typed.slice(0, length)).not.toMatch(/[a-z]/);
    }
    expect(maskConnectionString(typed).endsWith("@localhost/app")).toBe(true);
  });

  it("masks a password holding both @ and / in every frame while it is typed", () => {
    const typed = "postgres://alice:sec@re/t@localhost/app";
    for (let length = "postgres://a".length; length <= typed.length; length++) {
      const shown = maskConnectionString(typed.slice(0, length), true);
      // Once an "@" is typed, nothing after "://" shows while typing.
      const after = shown.slice("postgres://".length);
      expect(after, typed.slice(0, length)).not.toMatch(/[a-z]/);
    }
    // Submitted, the host and database show again.
    expect(maskConnectionString(typed).endsWith("@localhost/app")).toBe(true);
  });

  it("masks a login whose password starts like a port, in every frame while it is typed", () => {
    const typed = "postgres://alice:123/sec@localhost/app";
    for (let length = "postgres://a".length; length <= typed.length; length++) {
      const shown = maskConnectionString(typed.slice(0, length), true);
      expect(shown.slice("postgres://".length), typed.slice(0, length)).toMatch(
        /^[•:]*$/
      );
    }
    expect(maskConnectionString(typed).endsWith("@localhost/app")).toBe(true);
  });

  it("is never asked for SQLite", () => {
    expect(ids({ db: "sqlite" })).not.toContain("conn");
  });
});

describe("a Blank run", () => {
  it("asks the same questions, with no feature ticked", () => {
    const shown = frames({ start: "blank" });
    expect(Object.keys(shown)).toEqual(Object.keys(frames({})));
    expect(shown.features).toContain(
      "› [ ] Page Builder  design pages visually"
    );
    expect(shown.features).toContain(
      "  [ ] SEO  titles, sitemaps and redirects"
    );
    expect(shown.features).toContain("  [ ] Forms  contact and sign-up forms");
  });
});

describe("a Plugin run", () => {
  it("skips where it runs, the database, features, languages and images", () => {
    const shown = frames({ start: "plugin" });
    expect(Object.keys(shown)).toEqual([
      "name",
      "start",
      "agents",
      "agentRules",
    ]);
    expect(shown.name.split("\n")[0]).toBe("PROJECT · 1/2");
    expect(shown.agents.split("\n")[0]).toBe("CODING TOOLS · 2/2");
  });
});

describe("each answer to where the site runs", () => {
  it("Not sure yet: SQLite and the project's folder, no notes", () => {
    const shown = frames({ host: "unsure" });
    expect(shown.db).toContain("› ● SQLite");
    expect(shown.db).not.toContain("On Vercel");
    expect(shown.images).toContain("› ● This project’s folder");
    expect(shown.images).not.toContain("Vercel does not keep");
  });

  it("Vercel: PostgreSQL and Vercel Blob, each saying why", () => {
    const shown = frames({ host: "vercel" });
    expect(shown.db.split("\n").slice(1, 6)).toEqual([
      "◆ Database",
      "  On Vercel, SQLite cannot keep your data, so PostgreSQL is pre-selected.",
      "  ○ SQLite  works on your own computer and on a single server; on Vercel and similar hosts, use PostgreSQL or MySQL",
      "› ● PostgreSQL",
      "  ○ MySQL",
    ]);
    expect(ids({ host: "vercel" })).toContain("conn");
    expect(shown.images.split("\n").slice(1, 4)).toEqual([
      "◆ Where are uploaded images kept?",
      "  Vercel does not keep files written to the project folder, so Vercel Blob is pre-selected.",
      "  ○ This project’s folder",
    ]);
    expect(shown.images).toContain("› ● Vercel Blob");
  });

  it("My own server or Docker: SQLite and the project's folder, no notes", () => {
    const shown = frames({ host: "server" });
    expect(shown.db).toContain("› ● SQLite");
    expect(shown.db).not.toContain("On Vercel");
    expect(shown.images).toContain("› ● This project’s folder");
  });
});

describe("the coding tools", () => {
  it("asks no rules question once every tool is unticked", () => {
    expect(ids({ agents: [] })).not.toContain("agentRules");
  });
});
