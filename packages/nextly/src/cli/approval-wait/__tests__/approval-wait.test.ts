/**
 * A run held for a person's approval, as the command line shows and follows
 * it: what it prints, the QR code, the exit code each ending has, and the
 * following itself, read from a fake site through the real door client, so
 * the request's route, its answer's parsing and the loop are the real ones.
 */
import { describe, expect, it, vi } from "vitest";

import { API_KEYS_OPERATIONS } from "../../../operations/core/api-keys";
import type { SiteFetch } from "../../commands/login-site";
import type { ReachedSite } from "../../door-client/site-run";
import type { ApprovalState } from "../../render/json-document";
import { followHeldRun } from "../follow-on-site";
import {
  decidedExitCode,
  followApproval,
  followsHeldRun,
  heldLines,
  operationItemText,
  qrLines,
  type FollowFacts,
} from "../index";

const SITE = "https://shop.example.com";
const LINK = `${SITE}/admin/approvals/req-1`;

const HELD = {
  id: "req-1",
  link: LINK,
  expiresAt: "2026-12-18T10:00:00.000Z",
  summary: "Publish 3 posts, delete 1 post",
};

/** The site the run reached, as the door client hands it on. */
const site = {
  saved: { name: "shop", url: SITE, issuer: SITE },
  token: "ncc_token",
} as unknown as ReachedSite;

/** The request as the caller's route answers it, at `state`. */
function view(state: ApprovalState, extra: Record<string, unknown> = {}) {
  return {
    id: "req-1",
    state,
    link: LINK,
    expiresAt: HELD.expiresAt,
    summary: { title: HELD.summary },
    errorCode: null,
    result: null,
    ...extra,
  };
}

/** A site whose caller route answers each read with the next of `answers`, the last one after. */
function siteAnswering(answers: readonly unknown[]): {
  fetch: SiteFetch;
  urls: string[];
  bearers: string[];
} {
  const urls: string[] = [];
  const bearers: string[] = [];
  let next = 0;
  const fetch: SiteFetch = (url, init) => {
    urls.push(`${init.method} ${url}`);
    bearers.push(init.headers.authorization ?? "");
    const answer = answers[Math.min(next, answers.length - 1)];
    next += 1;
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve({
      status: 200,
      json: () => Promise.resolve(answer),
    });
  };
  return { fetch, urls, bearers };
}

/** No waiting between reads. */
const noPause = () => Promise.resolve();

describe("a held run's text", () => {
  it("says what the request asks, where to answer it and until when", () => {
    expect(heldLines(HELD)).toEqual([
      "Waiting for approval: Publish 3 posts, delete 1 post",
      `Approve or refuse it at ${LINK}`,
      `Request req-1, open until ${HELD.expiresAt}.`,
    ]);
  });

  it("still names the page for a site that sends no summary", () => {
    expect(heldLines({ ...HELD, summary: undefined })[0]).toBe(
      "Waiting for approval."
    );
  });

  it("draws the link as a QR code in block characters, with no escape sequence", async () => {
    const lines = await qrLines(new URL(LINK));
    expect(lines.length).toBeGreaterThan(10);
    expect(lines.join("")).toMatch(/^[ █▀▄]+$/u);
    // Every row of the code is as wide as the first.
    expect(new Set(lines.map(line => [...line].length)).size).toBe(1);
  });
});

describe("the exit code a followed request ends with", () => {
  it.each([
    ["ran", 0],
    ["failed", 1],
    ["out of date", 2],
    ["refused", 2],
    ["withdrawn", 2],
    ["expired", 2],
  ] as const)("%s ends with %i", (state, code) => {
    expect(decidedExitCode(state)).toBe(code);
  });
});

describe("following a request", () => {
  it("reads it until it is decided, telling each state it moves to", async () => {
    const { fetch, urls } = siteAnswering([
      view("waiting"),
      view("approved"),
      view("ran"),
    ]);
    const moved: string[] = [];
    const { approvalOnSite } = await import(
      "../../door-client/approval-on-site"
    );

    const followed = await followApproval({
      read: () => approvalOnSite(site, "ncc_token", "req-1", fetch),
      pause: noPause,
      signal: new AbortController().signal,
      moved: now => moved.push(now.state),
    });

    expect(followed).toMatchObject({
      kind: "decided",
      approval: { state: "ran" },
    });
    expect(moved).toEqual(["approved", "ran"]);
    expect(urls).toEqual(
      Array(3).fill(`GET ${SITE}/admin/api/command/approvals/req-1`)
    );
  });

  it("goes on past a read that failed, and stops after three in a row", async () => {
    const { approvalOnSite } = await import(
      "../../door-client/approval-on-site"
    );
    const lost = new Error("offline");

    const recovered = siteAnswering([lost, lost, view("refused")]);
    expect(
      await followApproval({
        read: () => approvalOnSite(site, "ncc_token", "req-1", recovered.fetch),
        pause: noPause,
        signal: new AbortController().signal,
      })
    ).toMatchObject({ kind: "decided", approval: { state: "refused" } });

    const gone = siteAnswering([lost]);
    expect(
      await followApproval({
        read: () => approvalOnSite(site, "ncc_token", "req-1", gone.fetch),
        pause: noPause,
        signal: new AbortController().signal,
      })
    ).toMatchObject({ kind: "lost" });
    expect(gone.urls).toHaveLength(3);
  });

  it("stops once the person stops waiting, reading nothing more", async () => {
    const stop = new AbortController();
    const read = vi.fn(() => {
      stop.abort();
      return Promise.resolve({
        id: "req-1",
        state: "waiting" as const,
        link: LINK,
        expiresAt: HELD.expiresAt,
        summary: null,
        errorCode: null,
        result: null,
      });
    });

    const followed = await followApproval({
      read,
      pause: noPause,
      signal: stop.signal,
    });

    expect(followed).toEqual({ kind: "stopped", state: "waiting" });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("ends a read in flight when the person stops waiting, rather than waiting for it", async () => {
    const stop = new AbortController();
    const { approvalOnSite } = await import(
      "../../door-client/approval-on-site"
    );
    // A site that never answers until the call is ended.
    const hanging: SiteFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason));
      });
    const following = followApproval({
      read: signal =>
        approvalOnSite(site, "ncc_token", "req-1", hanging, signal),
      pause: noPause,
      signal: stop.signal,
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    const started = Date.now();
    stop.abort();

    expect(await following).toEqual({ kind: "stopped", state: "waiting" });
    // Ended at once, well inside the read's own time limit.
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("ends stopped when the person stops during a read that then says the request ran", async () => {
    const stop = new AbortController();
    const followed = await followApproval({
      read: () => {
        stop.abort();
        return Promise.resolve({
          id: "req-1",
          state: "ran" as const,
          link: LINK,
          expiresAt: HELD.expiresAt,
          summary: null,
          errorCode: null,
          result: null,
        });
      },
      pause: noPause,
      signal: stop.signal,
    });

    expect(followed).toEqual({ kind: "stopped", state: "waiting" });
  });
});

describe("whether a held run is followed here", () => {
  const person: FollowFacts = {
    stdinIsTerminal: true,
    stdoutIsTerminal: true,
    outputMode: "text",
    wait: true,
    ci: false,
    siteAgent: null,
    localAgent: null,
  };

  it("follows a person's own run in their terminal", () => {
    expect(followsHeldRun(person)).toBe(true);
  });

  it.each([
    ["an agent pass, even in a terminal", { siteAgent: "Build agent" }],
    [
      "a coding agent running the command line in a terminal",
      { localAgent: "claude-code" },
    ],
    [
      "JSON output, by --json or NEXTLY_OUTPUT",
      { outputMode: "json" as const },
    ],
    ["--no-wait", { wait: false }],
    ["CI", { ci: true }],
    ["output that isn't a terminal", { stdoutIsTerminal: false }],
    ["input that isn't a terminal", { stdinIsTerminal: false }],
  ])("ends at once with 5 for %s", (_label, change) => {
    expect(followsHeldRun({ ...person, ...change })).toBe(false);
  });
});

describe("following a held run in a terminal", () => {
  function follow(
    answers: readonly unknown[],
    options: {
      link?: string;
      signal?: AbortSignal;
      token?: () => Promise<string>;
    } = {}
  ) {
    const lines: string[] = [];
    const open = vi.fn(() => Promise.resolve(true));
    const qr = vi.fn(() => Promise.resolve(["▀▄"]));
    const { fetch, bearers } = siteAnswering(answers);
    const run = followHeldRun(
      site,
      { ...HELD, link: options.link ?? LINK },
      ["  Publishes 3 posts"],
      {
        fetch,
        write: line => lines.push(line),
        open,
        qr,
        pause: noPause,
        signal: options.signal ?? new AbortController().signal,
        ...(options.token === undefined ? {} : { token: options.token }),
      }
    );
    return { run, lines, open, qr, bearers };
  }

  it("prints the plan and request, shows the QR code, opens a person's browser, and ends as the request did", async () => {
    const { run, lines, open, qr } = follow([view("approved"), view("ran")]);

    expect(await run).toEqual({ exitCode: 0, state: "ran", errors: [] });
    expect(lines).toEqual([
      "  Publishes 3 posts",
      ...heldLines(HELD),
      "▀▄",
      "Opened the approval page in your browser.",
      "Waiting for the decision. Press Ctrl-C to stop waiting; the request stays open.",
      "Approved. Running it now.",
      "Approved, and it ran.",
    ]);
    expect(open).toHaveBeenCalledWith(new URL(LINK));
    expect(qr).toHaveBeenCalledWith(new URL(LINK));
  });

  it("neither opens nor draws a link the site sent to another origin", async () => {
    const { run, lines, open, qr } = follow([view("expired")], {
      link: "https://elsewhere.example.net/approve",
    });

    expect(await run).toMatchObject({ exitCode: 2, state: "expired" });
    expect(open).not.toHaveBeenCalled();
    expect(qr).not.toHaveBeenCalled();
    expect(lines).toContain(
      "Approve or refuse it at https://elsewhere.example.net/approve"
    );
  });

  it("ends with 5, the request still open, when the person stops waiting", async () => {
    const stop = new AbortController();
    stop.abort();
    const { run, lines } = follow([view("waiting")], { signal: stop.signal });

    expect(await run).toEqual({ exitCode: 5, state: "waiting", errors: [] });
    expect(lines.at(-1)).toBe(
      `Stopped waiting. The request is still open: ${LINK}`
    );
  });

  it("names each operation's end when the approved run failed", async () => {
    const { run, lines } = follow([
      view("failed", {
        errorCode: "OPERATION_FAILED",
        result: [
          { operation: "posts.publish", status: "done", exitCode: 0 },
          {
            operation: "posts.delete",
            status: "failed",
            exitCode: 1,
            error: { code: "OPERATION_FAILED", message: "The post is locked." },
          },
        ],
      }),
    ]);

    expect(await run).toMatchObject({ exitCode: 1, state: "failed" });
    expect(lines.slice(-3)).toEqual([
      "Approved, but its run failed (OPERATION_FAILED).",
      "  posts.publish: done",
      "  posts.delete: failed: The post is locked.",
    ]);
  });

  it("says what ran stays when a run stopped part-way at a changed target", async () => {
    const { run, lines } = follow([
      view("out of date", {
        errorCode: "OPERATION_STOPPED_AT_CHANGED_TARGET",
        result: [
          { operation: "posts.publish", status: "done", exitCode: 0 },
          {
            operation: "posts.delete",
            status: "refused",
            exitCode: 2,
            error: {
              code: "OPERATION_STOPPED_AT_CHANGED_TARGET",
              message: "The post changed.",
            },
          },
        ],
      }),
    ]);

    expect(await run).toMatchObject({ exitCode: 2, state: "out of date" });
    expect(lines.slice(-3)).toEqual([
      "Approved, but it stopped where what it would change had changed since it was asked. What ran before that stays:",
      "  posts.publish: done",
      "  posts.delete: refused: The post changed.",
    ]);
  });

  it("says what it wrote stays when its one operation stopped part-way at a changed target", async () => {
    const { run, lines } = follow([
      view("out of date", {
        errorCode: "OPERATION_STOPPED_AT_CHANGED_TARGET",
        result: [
          {
            operation: "posts.publish",
            status: "refused",
            exitCode: 2,
            error: {
              code: "OPERATION_STOPPED_AT_CHANGED_TARGET",
              message: "The post changed after 2 of 3 were saved.",
            },
          },
        ],
      }),
    ]);

    expect(await run).toMatchObject({ exitCode: 2, state: "out of date" });
    expect(lines.slice(-2)).toEqual([
      "Approved, but it stopped where what it would change had changed since it was asked. What ran before that stays:",
      "  posts.publish: refused: The post changed after 2 of 3 were saved.",
    ]);
  });

  it("says nothing ran when a run was out of date before its first operation", async () => {
    const { run, lines } = follow([view("out of date")]);

    expect(await run).toMatchObject({ exitCode: 2, state: "out of date" });
    expect(lines.at(-1)).toBe(
      "Approved, but what it would change changed since it was asked, so nothing ran. Run the command again to ask again."
    );
  });

  it("keeps an approved request's state when the person stops waiting while its run goes on", async () => {
    const stop = new AbortController();
    let reads = 0;
    // The person stops as the second read begins, once the first said "approved".
    const token = () => {
      reads += 1;
      if (reads === 2) stop.abort();
      return Promise.resolve("ncc_token");
    };
    const { run, lines } = follow([view("approved")], {
      signal: stop.signal,
      token,
    });

    expect(await run).toMatchObject({ exitCode: 5, state: "approved" });
    expect(lines.slice(-2)).toEqual([
      "Approved. Running it now.",
      `Stopped waiting. It was approved and its run goes on: ${LINK}`,
    ]);
  });

  it("stops at once while a token renewal is under way, and ends once the renewal has kept the new sign-in", async () => {
    const stop = new AbortController();
    let finishRenewal: ((token: string) => void) | undefined;
    const token = () =>
      new Promise<string>(resolve => {
        finishRenewal = resolve;
      });
    const { run, lines } = follow([view("waiting")], {
      signal: stop.signal,
      token,
    });
    let ended = false;
    void run.then(() => {
      ended = true;
    });
    await vi.waitFor(() => expect(finishRenewal).toBeDefined());

    stop.abort();
    // Said at once, without waiting for the renewal.
    await vi.waitFor(() =>
      expect(lines.at(-1)).toBe(
        `Stopped waiting. The request is still open: ${LINK}`
      )
    );
    await new Promise(resolve => setTimeout(resolve, 20));
    // Not ended while the renewal could still be keeping the new sign-in.
    expect(ended).toBe(false);

    finishRenewal?.("token-2");
    expect(await run).toEqual({ exitCode: 5, state: "waiting", errors: [] });
  });

  it("asks for the caller's token again for each read, so a long wait outlives one token", async () => {
    let issued = 0;
    const token = vi.fn(() => Promise.resolve(`token-${++issued}`));
    const { run, bearers } = follow(
      [view("waiting"), view("approved"), view("ran")],
      { token }
    );

    expect(await run).toMatchObject({ exitCode: 0, state: "ran" });
    expect(bearers).toEqual([
      "Bearer token-1",
      "Bearer token-2",
      "Bearer token-3",
    ]);
  });
});

describe("reading a request the site describes at length", () => {
  it("cuts a long summary to show, rather than refusing the request", async () => {
    const { approvalOnSite } = await import(
      "../../door-client/approval-on-site"
    );
    const long = "Publish ".repeat(200);
    const { fetch } = siteAnswering([
      view("waiting", { summary: { title: long } }),
    ]);

    const read = await approvalOnSite(site, "ncc_token", "req-1", fetch);

    expect(read.summary).toBe(long.slice(0, 500));
  });
});

/**
 * A followed request for an API key, ended ran: the follow says, in the operation's own words,
 * which key was made and who holds it, and never anything that is the key. What separates this
 * from a plausible broken follow: the result read through the operation's output, which keeps only
 * its declared fields, so a field the site sent beyond them (a key, should one ever be stored) is
 * never printed; and the fixed line where the command line has no words of its own (the control).
 */
describe("following a request for an API key", () => {
  const request = API_KEYS_OPERATIONS.find(op => op.id === "api-keys.request");
  if (request === undefined) throw new Error("api-keys.request is not listed");
  const SECRET = "nx_live_abcdefgh_ThisIsTheSecretPartOfTheKey000000000";
  const ran = view("ran", {
    result: [
      {
        operation: request.id,
        status: "done",
        exitCode: 0,
        result: {
          id: "key-1",
          prefix: "nx_ab12",
          name: "Deploy bot",
          holder: "Sara Malik",
          key: SECRET,
        },
      },
    ],
  });

  it("says which key was made and who holds it, and never the key", async () => {
    const lines: string[] = [];
    const { fetch } = siteAnswering([ran]);
    const followed = await followHeldRun(site, HELD, [], {
      fetch,
      write: line => lines.push(line),
      open: () => Promise.resolve(false),
      qr: () => Promise.resolve([]),
      pause: noPause,
      signal: new AbortController().signal,
      itemText: operationItemText(request),
    });

    expect(followed).toEqual({ exitCode: 0, state: "ran", errors: [] });
    expect(lines.slice(-2)).toEqual([
      "Approved, and it ran.",
      "API key 'Deploy bot' (prefix nx_ab12) was made. Sara Malik holds it and will add it where the agent runs.",
    ]);
    expect(lines.join("\n")).not.toContain(SECRET);
    expect(JSON.stringify(followed)).not.toContain(SECRET);
  });

  it("prints the fixed line alone where it has no words for the operation (control)", async () => {
    const lines: string[] = [];
    const { fetch } = siteAnswering([ran]);
    await followHeldRun(site, HELD, [], {
      fetch,
      write: line => lines.push(line),
      open: () => Promise.resolve(false),
      qr: () => Promise.resolve([]),
      pause: noPause,
      signal: new AbortController().signal,
    });

    expect(lines.at(-1)).toBe("Approved, and it ran.");
  });
});
