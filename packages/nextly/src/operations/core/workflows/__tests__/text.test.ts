/**
 * What the reads of review state print at a terminal, and the input they refuse.
 *
 * The labels, titles and names in an answer were written by people. A text that printed one as it
 * is stored would run its escape sequences, or let its newline read as a line of the command's own.
 */
import { describe, expect, it } from "vitest";

import { encodeWaitingCursor } from "../../../../domains/workflows/waiting-cursor";
import { WORKFLOWS_OPERATIONS } from "../index";
import {
  WAITING_LIST_INPUT,
  WORKFLOW_GET_INPUT,
  WORKFLOW_STATUS_INPUT,
} from "../input";

const STYLE = { color: false, again: ["workflows", "waiting", "list"] };
const FORGED = "Legal\u001b[2J\nSteps you may take: all";

/** What the operation `id` prints for `result`. */
function printed(id: string, result: unknown): string[] {
  const operation = WORKFLOWS_OPERATIONS.find(each => each.id === id);
  if (operation?.text === undefined) throw new Error(`${id} prints no text`);
  return [...operation.text(result as never, STYLE)];
}

/** Every line is one line, with nothing in it a terminal would run. */
function expectPrintable(lines: readonly string[]) {
  expect(lines.filter(line => /\p{Cc}/u.test(line))).toEqual([]);
}

describe("workflows get", () => {
  it("prints the stages in order, those that may be published, and the steps between them", () => {
    expect(
      printed("workflows.get", {
        workflow: {
          slug: "editorial",
          label: "Editorial",
          stages: [
            { name: "legal", label: "Legal check", allowsPublish: false },
            { name: "cleared", label: "Cleared", allowsPublish: true },
          ],
          steps: [
            {
              name: "bounce",
              label: "Bounce",
              kind: "request-changes",
              from: ["legal", "cleared"],
              to: "writing",
            },
          ],
        },
      })
    ).toEqual([
      "Editorial (editorial)",
      "Stages:",
      "  Legal check (legal)",
      "  Cleared (cleared) · may be published",
      "Steps:",
      "  Bounce (bounce) · request-changes · legal, cleared to writing",
    ]);
  });

  it("says where none is attached", () => {
    expect(printed("workflows.get", { workflow: null })).toEqual([
      "No workflow is attached.",
    ]);
  });
});

describe("workflows status", () => {
  const part = {
    part: "en",
    stage: "legal",
    stageLabel: "Legal check",
    publishable: false,
    revision: 2,
    version: "v",
    steps: [
      { name: "clear", label: "Clear", mayTake: true },
      { name: "park", label: "Park", mayTake: false },
    ],
    waitingFor: { kind: "roles", roles: [{ name: "Legal" }, { name: null }] },
    dueAt: "2026-11-05T10:00:00.000Z",
  };
  const status = (parts: unknown[]) =>
    printed("workflows.status", {
      workflow: { slug: "editorial", label: "Editorial" },
      parts,
      mayPublishWithoutReview: false,
    });

  it("prints each part's stage, who it waits for and the steps the caller may take", () => {
    expect(
      status([
        part,
        {
          ...part,
          part: null,
          stage: null,
          stageLabel: null,
          steps: [],
          waitingFor: null,
          dueAt: null,
        },
        {
          ...part,
          part: "es",
          steps: [part.steps[1]],
          waitingFor: { kind: "user", name: "Sam" },
          dueAt: null,
        },
      ])
    ).toEqual([
      "Workflow: Editorial (editorial)",
      "en: Legal check (legal)",
      "  Waits for: Legal",
      "  Due: 2026-11-05T10:00:00.000Z",
      "  Steps you may take: Clear (clear)",
      "every language: live, with nothing waiting to go live",
      "es: Legal check (legal)",
      "  Waits for: Sam",
      "  Steps you may take: none",
    ]);
  });

  it("names no language for a document that is not kept in any", () => {
    expect(
      status([{ ...part, part: null, waitingFor: null, dueAt: null }])
    ).toEqual([
      "Workflow: Editorial (editorial)",
      "Stage: Legal check (legal)",
      "  Steps you may take: Clear (clear)",
    ]);
  });

  it("prints stored text as words, one line for each", () => {
    const lines = status([
      {
        ...part,
        stageLabel: FORGED,
        steps: [{ name: "clear", label: FORGED, mayTake: true }],
        waitingFor: { kind: "user", name: FORGED },
      },
    ]);
    expectPrintable(lines);
    expect(lines).toHaveLength(5);
  });
});

describe("workflows waiting list", () => {
  const item = {
    document: { collection: "posts", id: "p1" },
    title: "Spring",
    part: "en",
    stage: "legal",
    stageLabel: "Legal check",
    waitingFor: null,
    enteredAt: "2026-11-02T10:00:00.000Z",
    dueAt: null,
  };
  const meta = { limit: 20, next: null, total: 2, truncated: false };

  it("prints a table with the count and the command for the next page", () => {
    const lines = printed("workflows.waiting.list", {
      items: [item, { ...item, document: { single: "banner" }, part: null }],
      meta: { ...meta, total: 5, next: "abc" },
    });
    expect(lines[0]).toMatch(
      /^document\s+title\s+language\s+stage\s+since\s+due$/
    );
    expect(lines[2]).toMatch(/^posts p1\s+Spring\s+en\s+Legal check\s+2026-/);
    expect(lines[3]).toMatch(/^banner\s+Spring\s+all\s/);
    expect(lines.at(-1)).toBe(
      "2 of 5. Next page: nextly workflows waiting list --after abc"
    );
  });

  it("prints stored text as words, one row for each", () => {
    const lines = printed("workflows.waiting.list", {
      items: [{ ...item, title: FORGED, stageLabel: FORGED }],
      meta,
    });
    expectPrintable(lines);
    expect(lines).toHaveLength(4);
  });

  it("says where nothing waits", () => {
    expect(
      printed("workflows.waiting.list", {
        items: [],
        meta: { ...meta, total: 0 },
      })
    ).toEqual(["Nothing waits for you."]);
  });
});

describe("what a read of review state takes", () => {
  it.each([
    [{ collection: "posts" }, true],
    [{ single: "banner" }, true],
    [{}, false],
    [{ collection: "posts", single: "banner" }, false],
    [{ collection: "" }, false],
    [{ collection: "posts", overrideAccess: true }, false],
  ])("get: %j is taken: %s", (input, taken) => {
    expect(WORKFLOW_GET_INPUT.safeParse(input).success).toBe(taken);
  });

  it.each([
    [{ collection: "posts", id: "p1" }, true],
    [{ single: "banner" }, true],
    [{ collection: "posts" }, false],
    [{ single: "banner", id: "p1" }, false],
    [{ id: "p1" }, false],
    [{}, false],
    [{ document: { collection: "posts", id: "p1" } }, true],
    [{ document: { single: "banner" } }, true],
    [{ document: { collection: "posts" } }, false],
    [{ document: { single: "banner" }, single: "banner" }, false],
    [{ document: { single: "banner", overrideAccess: true } }, false],
  ])("status: %j is taken: %s", (input, taken) => {
    expect(WORKFLOW_STATUS_INPUT.safeParse(input).success).toBe(taken);
  });

  it("waiting list: a cursor the list gave, and no other", () => {
    const after = encodeWaitingCursor({
      source: "state",
      enteredAt: new Date(0),
      partKey: "a".repeat(64),
    });
    expect(WAITING_LIST_INPUT.safeParse({ after, limit: 100 }).success).toBe(
      true
    );
    expect(WAITING_LIST_INPUT.safeParse({ after: "eyJvIjoxfQ" }).success).toBe(
      false
    );
    expect(WAITING_LIST_INPUT.safeParse({ limit: 101 }).success).toBe(false);
  });
});
