/**
 * Two marks a comparison of sites needs, each held to core's reads:
 * - `person-reads`: runs as the person with no one permission asked, each
 *   read checked as it is made; refused to a plugin, to anything that
 *   writes, and to a caller who is not a person;
 * - `readsSiteFacts`: the site's schema and setup facts are handed only to
 *   an operation that declares it, even where the door gives them, and the
 *   mark is refused to a plugin and to anything that writes.
 */
import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../errors/nextly-error";
import type { Nextly } from "../../direct-api/nextly";
import type {
  OperationContext,
  OperationDefinition,
  OperationSiteFacts,
} from "../definition";
import { assembleOperationList, type OperationListSources } from "../list";
import { LOCAL_SITE } from "../run/local-site";
import type { SiteHandles } from "../run/request";

import { readOperation } from "./fixtures";
import {
  NO_ONE,
  NO_ROWS,
  newWorld,
  personCaller,
  recordingRules,
} from "./run-fixtures";

const PERSON_READS = {
  kind: "person-reads",
  reason: "Reads each collection as the person.",
} as const;

const FACTS: OperationSiteFacts = Object.freeze({
  schema: () => Promise.resolve({ collections: [], singles: [] }),
  setup: () => Promise.reject(new Error("not read in these tests")),
});

async function refusal(sources: OperationListSources): Promise<string[]> {
  const error = await assembleOperationList(sources).then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  if (!NextlyError.is(error)) throw new Error("the list was not refused");
  const problems = error.logContext?.problems;
  if (!Array.isArray(problems))
    throw new Error("the refusal lists no problems");
  return problems.map(String);
}

function fromPlugin(op: OperationDefinition): OperationListSources {
  return {
    core: [],
    plugins: [
      {
        name: "@nextlyhq/plugin-seo",
        owns: { collections: [], permissions: [] },
        operations: [
          { ...op, source: { kind: "plugin", name: "@nextlyhq/plugin-seo" } },
        ],
      },
    ],
  };
}

describe("person-reads, as the list checks it", () => {
  it("accepts one of core's reads (control)", async () => {
    const list = await assembleOperationList({
      core: [readOperation({ permission: PERSON_READS })],
    });
    expect(list.byId("posts.list")?.permission.kind).toBe("person-reads");
  });

  it("refuses it to a plugin", async () => {
    const problems = await refusal(
      fromPlugin(readOperation({ permission: PERSON_READS }))
    );
    expect(problems.join("\n")).toContain(
      "it reads as the person with no one permission (person-reads), which only Nextly's own operations may"
    );
  });

  it("refuses it to anything that writes", async () => {
    const problems = await refusal({
      core: [
        readOperation({
          permission: PERSON_READS,
          level: "change",
          dryRun: true,
        }),
      ],
    });
    expect(problems.join("\n")).toContain(
      "an operation that reads as the person with no one permission (person-reads) may only read"
    );
  });
});

describe("person-reads, as a run meets it", () => {
  it("runs as the person, asking no permission", async () => {
    const world = newWorld();
    const seen: OperationContext[] = [];
    const list = await assembleOperationList({
      core: [
        readOperation({
          permission: PERSON_READS,
          run: context => {
            seen.push(context);
            return Promise.resolve({ items: [] });
          },
        }),
      ],
    });
    const caller = personCaller(world, []);
    const outcome = await list.run(
      { operation: "posts.list", input: {}, door: "site", caller },
      { activity: NO_ROWS, approval: recordingRules(world), site: LOCAL_SITE }
    );
    expect(outcome.status).toBe("done");
    expect(caller.holds).not.toHaveBeenCalled();
    expect(seen[0]?.access).toEqual({ kind: "person", person: caller.person });
  });

  it("refuses a caller who is not a person, before its code runs", async () => {
    const world = newWorld();
    const run = vi.fn(() => Promise.resolve({ items: [] }));
    const list = await assembleOperationList({
      core: [
        readOperation({ permission: PERSON_READS, doors: ["local"], run }),
      ],
    });
    const outcome = await list.run(
      { operation: "posts.list", input: {}, door: "local", caller: NO_ONE },
      { activity: NO_ROWS, approval: recordingRules(world), site: LOCAL_SITE }
    );
    expect(outcome.status).toBe("refused");
    expect(run).not.toHaveBeenCalled();
  });
});

describe("readsSiteFacts", () => {
  it("hands the facts only to an operation that declares it, though the door gives them", async () => {
    const world = newWorld();
    const handed: Record<string, OperationSiteFacts | undefined> = {};
    const record = (id: string) => (context: OperationContext) => {
      handed[id] = context.siteFacts;
      return Promise.resolve({ items: [] });
    };
    const list = await assembleOperationList({
      core: [
        readOperation({ readsSiteFacts: true, run: record("posts.list") }),
        readOperation({
          id: "posts.find",
          command: ["posts", "find"],
          run: record("posts.find"),
        }),
      ],
    });
    for (const operation of ["posts.list", "posts.find"]) {
      const outcome = await list.run(
        {
          operation,
          input: {},
          door: "site",
          caller: personCaller(world, ["read-posts"]),
        },
        {
          activity: NO_ROWS,
          approval: recordingRules(world),
          site: LOCAL_SITE,
          siteFacts: FACTS,
        }
      );
      expect(outcome.status).toBe("done");
    }
    expect(handed["posts.list"]).toBe(FACTS);
    expect(handed["posts.find"]).toBeUndefined();
  });

  it("refuses the mark to a plugin", async () => {
    const problems = await refusal(
      fromPlugin(readOperation({ readsSiteFacts: true }))
    );
    expect(problems.join("\n")).toContain(
      "it is handed the site's schema and setup facts, which only Nextly's own operations may be"
    );
  });

  it("refuses the mark to anything that writes", async () => {
    const problems = await refusal({
      core: [
        readOperation({ readsSiteFacts: true, level: "change", dryRun: true }),
      ],
    });
    expect(problems.join("\n")).toContain(
      "it is handed the site's schema and setup facts, which only a read may be"
    );
  });

  it("refuses a mark that is neither true nor left out", async () => {
    const problems = await refusal({
      core: [
        readOperation({
          readsSiteFacts: false as unknown as true,
        }),
      ],
    });
    expect(problems.join("\n")).toContain(
      "its site-facts mark is false; it may only be true, or left out"
    );
  });
});

describe("roles through the site handle", () => {
  it("answers the roles read a comparison names, and refuses every other roles call", async () => {
    const world = newWorld();
    const roles = {
      find: vi.fn(() =>
        Promise.resolve({ items: [], meta: { hasNext: false } })
      ),
      create: vi.fn(() => Promise.resolve({ item: {} })),
      delete: vi.fn(() => Promise.resolve({})),
    };
    // A Direct API holding only a roles namespace, as the handle would be handed one.
    const site: SiteHandles = {
      forAccess: () => ({ nextly: { roles } as unknown as Nextly }),
    };
    const tried: Record<string, string> = {};
    const list = await assembleOperationList({
      core: [
        readOperation({
          permission: PERSON_READS,
          plan: undefined,
          run: async context => {
            for (const call of ["find", "create", "delete"] as const) {
              try {
                await (
                  context.site?.nextly.roles[call] as (
                    args: object
                  ) => Promise<unknown>
                )({});
                tried[call] = "answered";
              } catch (error) {
                tried[call] = NextlyError.is(error) ? error.code : "threw";
              }
            }
            return { items: [] };
          },
        }),
      ],
    });
    const outcome = await list.run(
      {
        operation: "posts.list",
        input: {},
        door: "site",
        caller: personCaller(world, []),
      },
      { activity: NO_ROWS, approval: recordingRules(world), site }
    );
    expect(outcome.status).toBe("done");
    expect(tried).toEqual({
      find: "answered",
      create: "FORBIDDEN",
      delete: "FORBIDDEN",
    });
    expect(roles.find).toHaveBeenCalledTimes(1);
    expect(roles.create).not.toHaveBeenCalled();
    expect(roles.delete).not.toHaveBeenCalled();
  });
});
