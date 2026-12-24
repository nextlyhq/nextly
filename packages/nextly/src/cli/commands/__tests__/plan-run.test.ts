/**
 * `nextly plan run`, over a fake site through the real door client: the plan file read and
 * checked, the commands resolved through the site's discovery document, one call sent, and what
 * the command line prints and exits with.
 *
 * - Without a saved site it is refused (exit 2) before the plan is read.
 * - A command the site does not run is refused before any call, naming its place and the
 *   nearest command the site does run.
 * - A plan past the door's body limit is refused naming the limit: a file never read whole, and a
 *   body past what the site's document states.
 * - Held: exit 5, one request's summary, link and id, and each command's plan.
 * - `--dry-run` sends `dryRun`, prints each plan, the combined summary and what a run would do.
 * - `--json` writes one document, the door's answer as its result and the request as `approval`.
 * - A person's own plan that would run at once is asked about once; a no sends nothing, and a
 *   person nobody can ask is refused.
 * - Ran: each command's result, and the exit code of the one that stopped it.
 *
 * What separates a correct command from a plausible broken one: a plan sent to a site that never
 * named one, an unknown command found only by the site (a call would be recorded), a size checked
 * after reading or not at all, a held plan's text that loses the request, a dry run that sends a
 * real run, a person's own plan sent unasked, and a stopped plan that exits 0.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The file reads `plan run` makes, observed: each still reads the file.
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

import type { DiscoveryDocument } from "../../../api/command-door/discovery/document";
import type { PlanOperation } from "../../door-client/plan-on-site";
import { reachSiteChecked, type ReachedSite } from "../../door-client/site-run";
import { CliError } from "../../errors/cli-error";
import type { TerminalAnswer } from "../../site-questions";
import type { SiteFetch } from "../login-site";
import { registerPlanCommands } from "../plan.command";
import {
  planRunOutcome,
  planRunText,
  readPlan,
  renderPlanRun,
  type PlanRunDeps,
} from "../plan-run";

const SITE = "https://shop.example.com";

/** The site's discovery document: two commands, and the door's limits. */
function discoveryOf(limits: Partial<DiscoveryDocument["limits"]> = {}) {
  return {
    nextly: { version: "0.0.2-alpha.107" },
    protocol: { current: 1, served: [1] },
    signIn: { issuer: SITE, methods: ["browser"] },
    operations: [
      {
        id: "posts.publish",
        version: 1,
        command: ["posts", "publish"],
        level: "change",
        long: false,
      },
      {
        id: "posts.delete",
        version: 1,
        command: ["posts", "delete"],
        level: "critical",
        long: false,
      },
    ],
    limits: {
      requestBytes: 1_048_576,
      files: "none",
      planOperations: 20,
      ...limits,
    },
  } satisfies DiscoveryDocument;
}

/** The site as the door client reached it: run by an agent unless `person`. */
function reachedSite(
  discovery: DiscoveryDocument,
  person = false
): ReachedSite {
  return {
    saved: { name: "shop", url: SITE, issuer: SITE },
    discovery,
    caller: { person: "Ada", agent: person ? null : "Build agent" },
    report: { environment: "production", held: false, schemaVersion: null },
    token: "ncc_token",
  } as ReachedSite;
}

/** A plan of one publish and one delete. */
const TWO = JSON.stringify([
  { command: "posts publish", data: { id: "128" } },
  { command: "nextly posts delete", data: { id: "129" } },
]);

/** A plan as the door answers it for an operation, at `level`. */
function plannedItem(operation: string, level: string, destroys = false) {
  return {
    operation,
    plan: {
      id: `plan-${operation}`,
      fingerprint: "sha256:00",
      level,
      steps: [`Step of ${operation}`],
      triggers: [],
      effects: { destroys },
    },
  };
}

const HELD_ANSWER = {
  message: "The plan of 2 operations waits for a person's approval.",
  status: "held",
  exitCode: 5,
  approval: {
    id: "req-1",
    link: `${SITE}/admin/approvals/req-1`,
    expiresAt: "2026-12-24T12:00:00.000Z",
    state: "waiting",
    summary: "Publish 1 post, delete 1 post",
  },
  items: [
    plannedItem("posts.publish", "change"),
    plannedItem("posts.delete", "critical", true),
  ],
};

/** A site that answers each POST with the next of `answers`, recording each body sent. */
function siteAnswering(answers: readonly { status: number; body: unknown }[]) {
  const sent: Record<string, unknown>[] = [];
  let next = 0;
  const fetch: SiteFetch = (_url, init) => {
    sent.push(JSON.parse(init.body ?? "{}") as Record<string, unknown>);
    const answer = answers[Math.min(next, answers.length - 1)];
    next += 1;
    return Promise.resolve({
      status: answer?.status ?? 500,
      json: () => Promise.resolve(answer?.body ?? {}),
    });
  };
  return { fetch, sent };
}

/** The deps of a run over `site`, the plan file `plan` read from any source. */
function depsOf(
  plan: string,
  site: ReachedSite,
  fetch: SiteFetch,
  options: { canPrompt?: boolean; answers?: TerminalAnswer[] } = {}
) {
  const written: string[] = [];
  const asked: string[] = [];
  const answers = [...(options.answers ?? [])];
  const deps: PlanRunDeps = {
    read: vi.fn(() => Promise.resolve({ text: plan })),
    reach: vi.fn((_name, check) => {
      check(site.discovery, site.saved);
      return Promise.resolve(site);
    }),
    fetch,
    facts: () =>
      Promise.resolve({
        canPrompt: options.canPrompt ?? false,
        siteAgent: site.caller.agent,
        localAgent: null,
      }),
    answer: question => {
      asked.push(question);
      return Promise.resolve(answers.shift() ?? null);
    },
    write: line => written.push(line),
    follows: () => Promise.resolve(false),
    follow: () => Promise.reject(new Error("not followed here")),
  };
  return { deps, written, asked };
}

/** `nextly plan run <args>` as Commander parses it, its action left out. */
function planRun(args: readonly string[]): Command {
  const program = new Command().exitOverride();
  registerPlanCommands(program);
  const run = program.commands
    .find(command => command.name() === "plan")
    ?.commands.find(command => command.name() === "run");
  if (run === undefined) throw new Error("plan run is not declared");
  run.action(() => {});
  // The plan file's name: every run below is handed its text by the fake `read`.
  program.parse(["node", "nextly", "plan", "run", "plan.json", ...args]);
  return run;
}

/** A run's outcome, with the operations it resolved. */
async function outcomeOf(args: readonly string[], deps: PlanRunDeps) {
  let operations: readonly PlanOperation[] = [];
  const outcome = await planRunOutcome(
    "plan.json",
    planRun(args),
    deps,
    seen => {
      operations = seen;
    }
  );
  return { outcome, operations };
}

const errorOf = (outcome: { errors?: readonly unknown[] }) =>
  outcome.errors?.[0] as CliError | undefined;

let siteBefore: string | undefined;
beforeEach(() => {
  siteBefore = process.env.NEXTLY_SITE;
  delete process.env.NEXTLY_SITE;
});
afterEach(() => {
  if (siteBefore === undefined) delete process.env.NEXTLY_SITE;
  else process.env.NEXTLY_SITE = siteBefore;
  vi.restoreAllMocks();
});

describe("nextly plan run, before anything is sent", () => {
  it("refuses a plan with no saved site, exit 2, before the plan is read", async () => {
    const site = siteAnswering([]);
    const { deps } = depsOf(TWO, reachedSite(discoveryOf()), site.fetch);
    const { outcome } = await outcomeOf([], deps);
    expect(outcome.exitCode).toBe(2);
    expect(errorOf(outcome)?.code).toBe("INPUT_REFUSED");
    expect(errorOf(outcome)?.what).toContain("runs only on a saved site");
    expect(deps.read).not.toHaveBeenCalled();
    expect(site.sent).toEqual([]);
  });

  it("refuses a command the site does not run, naming its place and the nearest it does, before any call", async () => {
    const site = siteAnswering([]);
    const plan = JSON.stringify([
      { command: "posts publish", data: { id: "1" } },
      { command: "posts publsh", data: { id: "2" } },
    ]);
    const { deps } = depsOf(plan, reachedSite(discoveryOf()), site.fetch);
    const { outcome } = await outcomeOf(["--site", "shop"], deps);
    expect(outcome.exitCode).toBe(1);
    expect(errorOf(outcome)?.code).toBe("INPUT_REFUSED");
    expect(errorOf(outcome)?.what).toBe(
      "Command 2 of the plan, `posts publsh`, is not one shop.example.com runs. Did you mean `posts publish`? Nothing was sent."
    );
    expect(site.sent).toEqual([]);
  });

  it("refuses a plan past the body limit the site states, naming it, before any call", async () => {
    const site = siteAnswering([]);
    const plan = JSON.stringify([
      { command: "posts publish", data: { id: "1", note: "x".repeat(300) } },
      { command: "posts delete", data: { id: "2" } },
    ]);
    const { deps } = depsOf(
      plan,
      reachedSite(discoveryOf({ requestBytes: 200 })),
      site.fetch
    );
    const { outcome } = await outcomeOf(["--site", "shop"], deps);
    expect(outcome.exitCode).toBe(1);
    expect(errorOf(outcome)?.what).toMatch(
      /is \d+ bytes, past the 200 bytes a site's command door takes in one call/
    );
    expect(site.sent).toEqual([]);
  });

  it("reads a file no further than the limit: one larger is refused unread", async () => {
    const folder = mkdtempSync(join(tmpdir(), "nextly-plan-run-"));
    try {
      const file = join(folder, "plan.json");
      writeFileSync(file, `[${" ".repeat(64)}]`);
      const reads = vi.mocked(readFile);
      reads.mockClear();
      expect(await readPlan(file, 16)).toEqual({ tooLarge: true });
      // Refused from its size alone: the file was never read.
      expect(reads).not.toHaveBeenCalled();
      expect(await readPlan(file, 1024)).toEqual({
        text: `[${" ".repeat(64)}]`,
      });
      expect(reads).toHaveBeenCalledTimes(1);
      expect(await readPlan(join(folder, "missing.json"), 16)).toEqual({
        unreadable: "no such file",
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("refuses a site whose discovery document states no limit for plans, naming the version it needs", async () => {
    const site = siteAnswering([]);
    const { deps } = depsOf(
      TWO,
      reachedSite(discoveryOf({ planOperations: undefined })),
      site.fetch
    );
    const { outcome } = await outcomeOf(["--site", "shop"], deps);
    expect(outcome.exitCode).toBe(2);
    expect(errorOf(outcome)?.code).toBe("SITE_OPERATION_NOT_OFFERED");
    expect(site.sent).toEqual([]);
  });
});

describe("reaching the site for a plan", () => {
  it("runs the plan's check on the site's discovery document before any credential is read", async () => {
    const folder = mkdtempSync(join(tmpdir(), "nextly-plan-reach-"));
    try {
      writeFileSync(
        join(folder, "nextly.sites.json"),
        JSON.stringify({ sites: { shop: { url: SITE, issuer: SITE } } })
      );
      const called: string[] = [];
      // Only the discovery document answers: any other call is recorded and refused.
      const fetch: SiteFetch = url => {
        called.push(url);
        return url.endsWith("/command/discovery")
          ? Promise.resolve({
              status: 200,
              json: () => Promise.resolve(discoveryOf()),
            })
          : Promise.reject(new Error(`called ${url}`));
      };
      const openStore = vi.fn(() =>
        Promise.reject(new Error("the sign-in store was opened"))
      );
      const refusal = new CliError("INPUT_REFUSED", {
        what: "The plan's check refused it.",
        why: "A test.",
        next: "Nothing.",
      });
      await expect(
        reachSiteChecked(
          "shop",
          {
            projectFolder: folder,
            fetch,
            settingsFolder: folder,
            openStore,
            now: Date.now,
            runner: () => Promise.resolve({ kind: "person" }),
          },
          () => {
            throw refusal;
          }
        )
      ).rejects.toBe(refusal);
      expect(openStore).not.toHaveBeenCalled();
      expect(called).toEqual([`${SITE}/admin/api/command/discovery`]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("nextly plan run, sent", () => {
  it("prints a held plan's one request and each command's plan, exit 5", async () => {
    const site = siteAnswering([{ status: 202, body: HELD_ANSWER }]);
    const { deps } = depsOf(TWO, reachedSite(discoveryOf()), site.fetch);
    const { outcome, operations } = await outcomeOf(["--site", "shop"], deps);

    expect(site.sent).toEqual([
      {
        plan: [
          { operation: "posts.publish", input: { id: "128" } },
          { operation: "posts.delete", input: { id: "129" } },
        ],
      },
    ]);
    expect(outcome.exitCode).toBe(5);
    expect(outcome.approval).toMatchObject({ id: "req-1", state: "waiting" });
    expect(planRunText(outcome, operations, false)).toEqual([
      "Waiting for approval: Publish 1 post, delete 1 post",
      `Approve or refuse it at ${SITE}/admin/approvals/req-1`,
      "Request req-1, open until 2026-12-24T12:00:00.000Z.",
      "1. nextly posts publish · level change",
      "   - Step of posts.publish",
      "2. nextly posts delete · level critical",
      "   - Step of posts.delete",
    ]);
  });

  it("sends a dry run as one, and prints each plan, the combined summary and what a run would do", async () => {
    const site = siteAnswering([
      {
        status: 200,
        body: {
          message: "Planned the plan. It would wait for one approval.",
          status: "planned",
          exitCode: 0,
          wouldBe: "held",
          summary: { title: "Publish 1 post, delete 1 post" },
          items: HELD_ANSWER.items,
        },
      },
    ]);
    const { deps } = depsOf(TWO, reachedSite(discoveryOf()), site.fetch);
    const { outcome, operations } = await outcomeOf(
      ["--site", "shop", "--dry-run"],
      deps
    );
    expect(site.sent).toHaveLength(1);
    expect(site.sent[0]).toMatchObject({ dryRun: true });
    expect(outcome.exitCode).toBe(0);
    expect(planRunText(outcome, operations, false)).toEqual([
      "Dry run: nothing was changed.",
      "Plan: Publish 1 post, delete 1 post",
      "1. nextly posts publish · level change",
      "   - Step of posts.publish",
      "2. nextly posts delete · level critical",
      "   - Step of posts.delete",
      "It would wait for one approval on the site's approval page.",
    ]);
  });

  it("writes one JSON document under --json: the door's answer as its result, the request as its approval", async () => {
    const site = siteAnswering([{ status: 202, body: HELD_ANSWER }]);
    const { deps } = depsOf(TWO, reachedSite(discoveryOf()), site.fetch);
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((
      chunk: unknown,
      done?: unknown
    ) => {
      written.push(String(chunk));
      if (typeof done === "function") (done as () => void)();
      return true;
    }) as typeof process.stdout.write);

    const exitCode = await renderPlanRun({
      mode: "json",
      run: () =>
        planRunOutcome(
          "plan.json",
          planRun(["--site", "shop", "--json"]),
          deps
        ),
      operations: () => [],
      verbose: false,
    });

    expect(exitCode).toBe(5);
    expect(written).toHaveLength(1);
    const document = JSON.parse(written[0] ?? "{}") as Record<string, unknown>;
    expect(document).toMatchObject({
      schema: "nextly.plan.run/1",
      command: "plan run",
      ok: false,
      exitCode: 5,
      target: { door: "site", site: { name: "shop", role: "live" } },
      actor: { person: "Ada", agent: "Build agent" },
      approval: { id: "req-1", state: "waiting" },
      result: { status: "held", exitCode: 5 },
    });
    expect(document.result).not.toHaveProperty("approval");
  });

  it("prints each command's result when the plan ran, and exits with the code of the one that stopped it", async () => {
    const site = siteAnswering([
      {
        status: 200,
        body: {
          message: "Stopped after 1 of 2 operations ran.",
          status: "stopped",
          exitCode: 2,
          results: [
            { operation: "posts.publish", status: "done", exitCode: 0 },
            {
              operation: "posts.delete",
              status: "refused",
              exitCode: 2,
              error: { code: "OPERATION_PLAN_CHANGED", message: "It changed." },
            },
          ],
        },
      },
    ]);
    const { deps } = depsOf(TWO, reachedSite(discoveryOf()), site.fetch);
    const { outcome, operations } = await outcomeOf(["--site", "shop"], deps);
    expect(outcome.exitCode).toBe(2);
    expect(planRunText(outcome, operations, false)).toEqual([
      "1. nextly posts publish: done",
      "2. nextly posts delete: refused: It changed.",
      "Stopped after 1 of 2 commands ran.",
    ]);
  });
});

describe("nextly plan run, a person's own plan", () => {
  /** The dry run's answer for a plan of two changes that would run at once. */
  const WOULD_RUN = {
    status: 200,
    body: {
      message: "Planned the plan. It would run now.",
      status: "planned",
      exitCode: 0,
      wouldBe: "run",
      summary: { title: "Publish 2 posts" },
      items: [
        plannedItem("posts.publish", "change"),
        plannedItem("posts.publish", "change"),
      ],
    },
  };
  const PUBLISH_TWO = JSON.stringify([
    { command: "posts publish", data: { id: "1" } },
    { command: "posts publish", data: { id: "2" } },
  ]);

  it("asks once before a plan that would run at once, and a no sends nothing to run", async () => {
    const site = siteAnswering([WOULD_RUN]);
    const { deps, asked } = depsOf(
      PUBLISH_TWO,
      reachedSite(discoveryOf(), true),
      site.fetch,
      { canPrompt: true, answers: ["n"] }
    );
    const { outcome } = await outcomeOf(["--site", "shop"], deps);
    expect(asked).toEqual(["Run this on shop.example.com? [y/N]"]);
    expect(outcome).toMatchObject({ exitCode: 2, declined: true });
    expect(errorOf(outcome)?.code).toBe("SITE_RUN_DECLINED");
    // The dry run alone: nothing was sent to run.
    expect(site.sent).toHaveLength(1);
    expect(site.sent[0]).toMatchObject({ dryRun: true });
  });

  it("sends the plan once the person answers yes", async () => {
    const site = siteAnswering([
      WOULD_RUN,
      {
        status: 200,
        body: {
          message: "Ran 2 operations.",
          status: "done",
          exitCode: 0,
          results: [
            { operation: "posts.publish", status: "done", exitCode: 0 },
            { operation: "posts.publish", status: "done", exitCode: 0 },
          ],
        },
      },
    ]);
    const { deps } = depsOf(
      PUBLISH_TWO,
      reachedSite(discoveryOf(), true),
      site.fetch,
      { canPrompt: true, answers: ["y"] }
    );
    const { outcome } = await outcomeOf(["--site", "shop"], deps);
    expect(outcome.exitCode).toBe(0);
    expect(site.sent).toHaveLength(2);
    expect(site.sent[1]).not.toHaveProperty("dryRun");
  });

  it("refuses a person's own plan that nobody can be asked about here, sending nothing to run", async () => {
    const site = siteAnswering([WOULD_RUN]);
    const { deps } = depsOf(
      PUBLISH_TWO,
      reachedSite(discoveryOf(), true),
      site.fetch,
      { canPrompt: false }
    );
    const { outcome } = await outcomeOf(["--site", "shop"], deps);
    expect(outcome.exitCode).toBe(2);
    expect(errorOf(outcome)?.code).toBe("SITE_RUN_CONFIRMATION_REQUIRED");
    expect(site.sent).toHaveLength(1);
  });
});
