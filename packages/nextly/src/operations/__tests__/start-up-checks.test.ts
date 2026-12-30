/**
 * The refusals that stop Nextly from starting: two operations behind one ID or
 * one set of command words, from core or from a plugin, and declarations that
 * break the list's rules on their own.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { NextlyError } from "../../errors/nextly-error";
import type { Door, OperationDefinition, OperationRun } from "../definition";
import { levelForRun } from "../levels";
import { assembleOperationList, type OperationListSources } from "../list";
import { showsWhatTheSiteHolds } from "../start-up-checks";

import { readOperation, settingsSetLike, writeOperation } from "./fixtures";

const SEO_PLUGIN = "@nextlyhq/plugin-seo";

/**
 * What the SEO fixture plugin owns: the permission the fixtures declare, so a
 * test about another rule meets no refusal of a permission it does not own.
 */
const SEO_OWNS = { collections: [], permissions: ["read-posts"] };

/** The problems assembling `sources` is refused with; fails when it is not refused. */
async function refusal(sources: OperationListSources): Promise<string[]> {
  const error = await assembleOperationList(sources).then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  if (!NextlyError.is(error)) throw new Error("the list was not refused");
  const problems = error.logContext?.problems;
  if (!Array.isArray(problems))
    throw new Error("the refusal lists no problems");
  // The message developers read names the same problems.
  for (const problem of problems)
    expect(error.publicMessage).toContain(String(problem));
  return problems.map(String);
}

function fromPlugin(op: OperationDefinition): OperationDefinition {
  return { ...op, source: { kind: "plugin", name: SEO_PLUGIN } };
}

describe("two operations claiming one name", () => {
  it("refuses two core operations with one ID, naming both sources", async () => {
    const problems = await refusal({
      core: [readOperation(), readOperation({ command: ["posts", "find"] })],
    });
    expect(problems).toEqual([
      'Two operations claim the ID "posts.list": one from core ("nextly posts list") and one from core ("nextly posts find")',
    ]);
  });

  it("refuses two core operations with one set of command words, naming both", async () => {
    const problems = await refusal({
      core: [readOperation(), readOperation({ id: "posts.find" })],
    });
    expect(problems).toEqual([
      'Two operations claim the command words "nextly posts list": "posts.list" from core and "posts.find" from core',
    ]);
  });

  it("refuses a plugin's operation whose ID is a core one's, naming the plugin", async () => {
    const problems = await refusal({
      core: [readOperation()],
      plugins: [
        {
          name: SEO_PLUGIN,
          owns: SEO_OWNS,
          operations: [fromPlugin(readOperation({ command: ["seo", "list"] }))],
        },
      ],
    });
    expect(problems).toEqual([
      `Two operations claim the ID "posts.list": one from core ("nextly posts list") and one from plugin "${SEO_PLUGIN}" ("nextly seo list")`,
    ]);
  });

  it("refuses a plugin's operation whose command words are a core one's", async () => {
    const problems = await refusal({
      core: [readOperation()],
      plugins: [
        {
          name: SEO_PLUGIN,
          owns: SEO_OWNS,
          operations: [fromPlugin(readOperation({ id: "seo.list" }))],
        },
      ],
    });
    // Its noun is core's too, which is refused on its own (`plugin-claims`).
    expect(problems).toEqual([
      `Two operations claim the command words "nextly posts list": "posts.list" from core and "seo.list" from plugin "${SEO_PLUGIN}"`,
      `Operation "seo.list" from plugin "${SEO_PLUGIN}": its command "nextly posts list" leads with "posts", one of core's nouns; a plugin's commands go under a noun of its own`,
    ]);
  });

  it("refuses an old name that is another operation's command", async () => {
    const problems = await refusal({
      core: [
        readOperation(),
        writeOperation({
          aliases: [
            {
              command: ["posts", "list"],
              addedIn: "0.0.2-alpha.90",
              removableFrom: "0.1.0",
            },
          ],
        }),
      ],
    });
    expect(problems).toEqual([
      'Two operations claim the command words "nextly posts list": "posts.list" from core and "posts.publish" from core',
    ]);
  });

  it("assembles distinct operations from core and a plugin (control)", async () => {
    const list = await assembleOperationList({
      core: [
        readOperation(),
        writeOperation({
          aliases: [
            {
              command: ["publish"],
              addedIn: "0.0.2-alpha.90",
              removableFrom: "0.1.0",
            },
          ],
        }),
      ],
      plugins: [
        {
          name: SEO_PLUGIN,
          owns: SEO_OWNS,
          operations: [
            fromPlugin(
              readOperation({ id: "seo.audit", command: ["seo", "audit"] })
            ),
          ],
        },
      ],
    });
    expect(list.operations.map(op => op.id)).toEqual([
      "posts.list",
      "posts.publish",
      "seo.audit",
    ]);
    expect(list.byCommand(["publish"])?.id).toBe("posts.publish");
    expect(list.byId("seo.audit")?.source).toEqual({
      kind: "plugin",
      name: SEO_PLUGIN,
    });
  });
});

describe("an operation that writes", () => {
  it("is refused without a dry run", async () => {
    const problems = await refusal({
      core: [writeOperation({ dryRun: false })],
    });
    expect(problems).toEqual([
      'Operation "posts.publish" from core: it writes but offers no dry run',
    ]);
  });

  it("is refused without a dry run when only an input raises it above read", async () => {
    const problems = await refusal({
      core: [
        readOperation({
          raise: [{ when: "always", level: "draft", applies: () => true }],
        }),
      ],
    });
    expect(problems).toEqual([
      'Operation "posts.list" from core: it writes but offers no dry run',
    ]);
  });

  it("needs no dry run when it changes only project files on this machine", async () => {
    const list = await assembleOperationList({
      core: [
        writeOperation({
          id: "types.generate",
          command: ["types", "generate"],
          level: "draft",
          doors: ["local"],
          permission: {
            kind: "project",
            reason: "Writes the generated types file in the project.",
          },
          dryRun: false,
        }),
      ],
    });
    expect(list.byId("types.generate")?.dryRun).toBe(false);
  });
});

describe("an operation's own code", () => {
  it("is refused without a plan where it writes", async () => {
    const problems = await refusal({
      core: [writeOperation({ plan: undefined })],
    });
    expect(problems).toEqual([
      'Operation "posts.publish" from core: it may write but has no plan()',
    ]);
  });

  it("is refused without a plan when only an input raises it above read", async () => {
    const problems = await refusal({
      core: [
        readOperation({
          plan: undefined,
          dryRun: true,
          raise: [{ when: "always", level: "draft", applies: () => true }],
        }),
      ],
    });
    expect(problems).toEqual([
      'Operation "posts.list" from core: it may write but has no plan()',
    ]);
  });

  it("needs no plan for a plain read (control)", async () => {
    const list = await assembleOperationList({
      core: [readOperation({ plan: undefined })],
    });
    expect(list.byId("posts.list")?.level).toBe("read");
  });

  it.each([
    ["run", "it has no run()"],
    ["plan", 'its plan is "a plan", not a function'],
  ])(
    "refuses a %s given as text instead of a function",
    async (fact, refusal_) => {
      const op = {
        ...writeOperation(),
        [fact]: "a plan",
      } as unknown as OperationDefinition;
      const problems = await refusal({ core: [op] });
      expect(problems).toEqual([
        `Operation "posts.publish" from core: ${refusal_}`,
      ]);
    }
  );
});

describe("a level an input could lower", () => {
  it("is refused at registration", async () => {
    const problems = await refusal({
      core: [
        {
          ...settingsSetLike,
          raise: [
            {
              when: "the key is the site title",
              level: "draft",
              applies: () => true,
            },
          ],
        },
      ],
    });
    expect(problems).toEqual([
      'Operation "settings.set" from core: its raise rule "the key is the site title" would lower the level from change to draft; an input may only raise it',
    ]);
  });

  it("is not refused when the rule raises (control)", async () => {
    const list = await assembleOperationList({ core: [settingsSetLike] });
    expect(list.byId("settings.set")?.raise).toHaveLength(1);
  });
});

describe("the doors an operation declares", () => {
  it("refuses an operation that changes project files on the site or chat door", async () => {
    const problems = await refusal({
      core: [
        writeOperation({
          id: "types.generate",
          command: ["types", "generate"],
          doors: ["local", "site"],
          permission: {
            kind: "project",
            reason: "Writes a file in the project.",
          },
        }),
      ],
    });
    expect(problems).toEqual([
      'Operation "types.generate" from core: a project operation runs only on local, not site',
    ]);
  });

  it("refuses a maintenance operation on the site door", async () => {
    const problems = await refusal({
      core: [
        writeOperation({
          id: "repair.columns",
          command: ["repair", "columns"],
          doors: ["local", "site"],
          permission: { kind: "maintenance", reason: "Repairs columns." },
        }),
      ],
    });
    expect(problems).toEqual([
      'Operation "repair.columns" from core: a maintenance operation runs only on local and deploy, not site',
    ]);
  });

  it("refuses a plugin's operation on the deploy door", async () => {
    const problems = await refusal({
      core: [],
      plugins: [
        {
          name: SEO_PLUGIN,
          owns: SEO_OWNS,
          operations: [
            fromPlugin(
              readOperation({ id: "seo.audit", doors: ["local", "deploy"] })
            ),
          ],
        },
      ],
    });
    expect(problems).toEqual([
      `Operation "seo.audit" from plugin "${SEO_PLUGIN}": a plugin's operation may not run on the deploy door`,
    ]);
  });

  it("refuses a chat mark on an operation that does not run on the chat door", async () => {
    const problems = await refusal({
      core: [readOperation({ chatExposed: true })],
    });
    expect(problems).toEqual([
      'Operation "posts.list" from core: it is marked as seen by chat apps but does not run on the chat door',
    ]);
  });

  it("refuses a read of core's that does not say whether it shows what the site holds, and a mark that is no yes or no", async () => {
    const { showsSiteData: _mark, ...silent } = readOperation();
    expect(await refusal({ core: [silent] })).toEqual([
      'Operation "posts.list" from core: it only reads and does not say whether its answer shows what the site holds (showsSiteData)',
    ]);
    expect(
      await refusal({
        core: [readOperation({ showsSiteData: "no" as never })],
      })
    ).toEqual([
      'Operation "posts.list" from core: its mark for showing what the site holds is "no", not true or false',
    ]);
    // An operation that may write has nothing to say.
    const { showsSiteData: _none, ...write } = writeOperation();
    expect(
      (await assembleOperationList({ core: [write] })).operations
    ).toHaveLength(1);
  });

  it("takes a plugin's read that does not say it as one that shows it", async () => {
    const { showsSiteData: _mark, ...silent } = fromPlugin(
      readOperation({
        id: "seo.audit",
        command: ["seo", "audit"],
        permission: { kind: "own-data", reason: "Reads only its own data." },
      })
    );
    const { operations } = await assembleOperationList({
      core: [],
      plugins: [
        {
          name: SEO_PLUGIN,
          owns: SEO_OWNS,
          operations: [silent],
        },
      ],
    });
    expect(operations.map(showsWhatTheSiteHolds)).toEqual([true]);
  });
});

describe("other rules of a declaration", () => {
  it.each([
    [
      "an operation that says it is core but a plugin registered",
      {
        name: SEO_PLUGIN,
        op: readOperation({ id: "seo.audit", command: ["seo", "audit"] }),
      },
      `it says it comes from core, but plugin "${SEO_PLUGIN}" registered it`,
    ],
    [
      "own-data access claimed by core",
      {
        op: readOperation({
          permission: { kind: "own-data", reason: "Reads its own rows." },
        }),
      },
      "only a plugin's operation may read its own data without a permission",
    ],
    [
      "a read that destroys",
      {
        op: readOperation({
          effects: {
            destroys: true,
            idempotent: true,
            outside: false,
            spendsAi: false,
          },
        }),
      },
      "its level is read but it destroys data",
    ],
    [
      "exit code 5 given another meaning",
      {
        op: readOperation({
          exitCodes: [{ code: 5, meaning: "the cache was cold" }],
        }),
      },
      `it gives exit code 5 a meaning of its own; 5 always means "waiting for a person's approval"`,
    ],
    [
      "an example that does not parse",
      {
        op: readOperation({
          examples: [{ summary: "Too many", input: { limit: 500 } }],
        }),
      },
      'its example "Too many" does not parse against its input schema',
    ],
    [
      "a summary of two lines",
      { op: readOperation({ summary: "List posts\nnewest first" }) },
      "its summary is more than one line",
    ],
    [
      "a command word in upper case",
      { op: readOperation({ command: ["Posts", "list"] }) },
      'its command word "Posts" is not lower case letters, digits and inner hyphens',
    ],
  ] satisfies [string, { name?: string; op: OperationDefinition }, string][])(
    "refuses %s",
    async (
      _case,
      declared: { name?: string; op: OperationDefinition },
      expected
    ) => {
      const { name, op } = declared;
      const sources: OperationListSources = name
        ? { core: [], plugins: [{ name, operations: [op], owns: SEO_OWNS }] }
        : { core: [op] };
      const problems = await refusal(sources);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(expected);
    }
  );

  it("lets an operation say what its own exit code 2 and 3 mean (control)", async () => {
    const list = await assembleOperationList({
      core: [
        readOperation({
          exitCodes: [
            {
              code: 2,
              meaning: "an applied migration file was edited since it ran",
            },
            { code: 3, meaning: "an applied migration's file is missing" },
          ],
        }),
      ],
    });
    expect(list.byId("posts.list")?.exitCodes.map(entry => entry.code)).toEqual(
      [2, 3]
    );
  });

  it("reports every problem at once, each naming its operation", async () => {
    const problems = await refusal({
      core: [
        writeOperation({ dryRun: false }),
        readOperation({ input: z.object({ limit: z.string() }) }),
      ],
    });
    expect(problems).toEqual([
      'Operation "posts.publish" from core: it writes but offers no dry run',
      expect.stringMatching(
        /^Operation "posts\.list" from core: its example "The first ten posts" does not parse/
      ),
    ]);
  });
});

describe("the deploy door", () => {
  const maintenance = {
    kind: "maintenance",
    reason: "Brings the schema up to the code.",
  } as const;

  it("is refused to a core operation outside its fixed set, naming it", async () => {
    const problems = await refusal({
      core: [
        readOperation({
          id: "content.list",
          command: ["content", "list"],
          doors: ["local", "deploy", "site"],
        }),
      ],
    });
    expect(problems).toEqual([
      'Operation "content.list" from core: it runs on the deploy door, which only migrate, migrations.status, migrations.check, doctor may',
    ]);
  });

  it("is open to an operation in the set (control)", async () => {
    const list = await assembleOperationList({
      core: [
        writeOperation({
          id: "migrate",
          command: ["migrate"],
          doors: ["local", "deploy"],
          permission: maintenance,
        }),
        readOperation({
          id: "migrations.status",
          command: ["migrations", "status"],
          doors: ["local", "deploy"],
          permission: maintenance,
        }),
      ],
    });
    expect(list.operations.map(op => op.id)).toEqual([
      "migrate",
      "migrations.status",
    ]);
  });

  it("is refused to an operation in the set that needs a person's permission", async () => {
    const problems = await refusal({
      core: [
        readOperation({
          id: "migrations.status",
          command: ["migrations", "status"],
          doors: ["local", "deploy"],
        }),
      ],
    });
    expect(problems).toEqual([
      'Operation "migrations.status" from core: it runs on the deploy door but is not a maintenance operation; the deployment holds no stored permission',
    ]);
  });
});

describe("the permission an operation needs", () => {
  it.each(["posts:read", "Read-posts", "readposts", `read-${"x".repeat(100)}`])(
    "is refused when %s is not spelled as permissions are stored",
    async name => {
      const problems = await refusal({
        core: [readOperation({ permission: { kind: "permission", name } })],
      });
      expect(problems).toEqual([
        `Operation "posts.list" from core: its permission ${JSON.stringify(name)} is not spelled as permissions are stored (<action>-<slug>, as read-posts)`,
      ]);
    }
  );

  it.each([
    "read-posts",
    "update-site_settings",
    "publish-without-review-posts",
  ])("is accepted as %s (control)", async name => {
    const list = await assembleOperationList({
      core: [readOperation({ permission: { kind: "permission", name } })],
    });
    expect(list.byId("posts.list")?.permission).toEqual({
      kind: "permission",
      name,
    });
  });
});

describe("an operation judged on the background run it reads or steers", () => {
  /** A read of one run, as core's jobs operations declare it. */
  const followsRuns = {
    kind: "background-run",
    reason: "A person follows the runs of the operations they may run.",
  } as const;

  it("is refused to a plugin's operation, whatever its ID", async () => {
    const problems = await refusal({
      core: [],
      plugins: [
        {
          name: SEO_PLUGIN,
          owns: SEO_OWNS,
          operations: [
            fromPlugin(
              readOperation({
                id: "jobs.peek",
                // Under a noun of the plugin's own, so this is the one refusal.
                command: ["seo", "peek"],
                permission: followsRuns,
              })
            ),
          ],
        },
      ],
    });
    expect(problems).toEqual([
      `Operation "jobs.peek" from plugin "${SEO_PLUGIN}": it is judged on the background run it reads or steers (background-run), which only core's own jobs.* operations may be`,
    ]);
  });

  it("is refused to a core operation outside the jobs operations", async () => {
    const problems = await refusal({
      core: [readOperation({ permission: followsRuns })],
    });
    expect(problems).toEqual([
      `Operation "posts.list" from core: it is judged on the background run it reads or steers (background-run), which only core's own jobs.* operations may be`,
    ]);
  });

  it("is accepted for a core jobs operation (control)", async () => {
    const list = await assembleOperationList({
      core: [
        readOperation({
          id: "jobs.peek",
          command: ["jobs", "peek"],
          permission: followsRuns,
        }),
      ],
    });
    expect(list.byId("jobs.peek")?.permission).toEqual(followsRuns);
  });
});

describe("an operation judged on the collection or Single its input names", () => {
  /** A read of what the input names, as core's content operations declare it. */
  const readsWhatItNames = {
    kind: "entity",
    action: "read",
    reason: "Needs the permission on the collection or Single it names.",
  } as const;
  const ONLY_CORE =
    "it is judged on the collection or Single its input names (entity), which only core's own content.* and trash.* operations may be";

  it("is refused to a plugin's operation, whatever its ID", async () => {
    const problems = await refusal({
      core: [],
      plugins: [
        {
          name: SEO_PLUGIN,
          owns: SEO_OWNS,
          operations: [
            fromPlugin(
              readOperation({
                id: "content.peek",
                // Under a noun of the plugin's own, so this is the one refusal.
                command: ["seo", "peek"],
                permission: readsWhatItNames,
              })
            ),
          ],
        },
      ],
    });
    expect(problems).toEqual([
      `Operation "content.peek" from plugin "${SEO_PLUGIN}": ${ONLY_CORE}`,
    ]);
  });

  it.each(["posts.list", "contents.list"])(
    "is refused to a core operation outside the content and trash operations: %s",
    async id => {
      const problems = await refusal({
        core: [readOperation({ id, permission: readsWhatItNames })],
      });
      expect(problems).toEqual([`Operation "${id}" from core: ${ONLY_CORE}`]);
    }
  );

  it("is refused for an action no stored permission names, and without its reason", async () => {
    const problems = await refusal({
      core: [
        readOperation({
          id: "content.list",
          command: ["content", "list"],
          permission: {
            ...readsWhatItNames,
            action: "manage",
            reason: "",
          } as unknown as OperationDefinition["permission"],
        }),
      ],
    });
    expect(problems).toEqual([
      'Operation "content.list" from core: it needs no permission (entity) but gives no reason',
      'Operation "content.list" from core: its permission\'s action is "manage", not one of read, create, update, delete, publish, unpublish, restore, empty',
    ]);
  });

  it.each(["content.list", "trash.list"])(
    "is accepted for core's own %s (control)",
    async id => {
      const list = await assembleOperationList({
        core: [
          readOperation({
            id,
            command: id.split("."),
            permission: readsWhatItNames,
          }),
        ],
      });
      expect(list.byId(id)?.permission).toEqual(readsWhatItNames);
    }
  );
});

describe("a long operation", () => {
  it("writes, since every run records a background run, so a read-level one must offer a dry run", async () => {
    const problems = await refusal({
      core: [readOperation({ long: true })],
    });
    expect(problems).toEqual([
      'Operation "posts.list" from core: it writes but offers no dry run',
    ]);
  });

  const long = { long: true, dryRun: true } as const;

  it("is refused on an agents' door that can't hold its run to the credential that started it", async () => {
    expect(
      await refusal({
        core: [readOperation({ ...long, doors: ["site", "chat"] })],
      })
    ).toEqual([
      'Operation "posts.list" from core: it is long-running and runs on the chat door, which can\'t hold its background run to the credential that started it',
    ]);
  });

  it("is refused where agents reach it with no one permission its run can be held to", async () => {
    const readsWhatItNames = {
      kind: "entity",
      action: "read",
      reason: "The collection the input names.",
    } as const;
    const onContent = {
      id: "content.list",
      command: ["content", "list"],
      permission: readsWhatItNames,
    };
    expect(
      await refusal({
        core: [readOperation({ ...long, ...onContent, doors: ["site"] })],
      })
    ).toEqual([
      'Operation "content.list" from core: it is long-running and agents reach it, so its background run is held to one stored permission at every pass, and it names none',
    ]);
  });

  it.each([
    ["on the site door, with a stored permission", ["local", "site"]],
    ["on the person's own machine alone", ["local"]],
  ] as const)("is accepted %s (control)", async (_where, doors) => {
    const list = await assembleOperationList({
      core: [readOperation({ ...long, doors: [...doors] })],
    });
    expect(list.byId("posts.list")?.long).toBe(true);
  });

  it("is accepted on the chat door once it isn't long (control)", async () => {
    const list = await assembleOperationList({
      core: [readOperation({ doors: ["site", "chat"] })],
    });
    expect(list.byId("posts.list")?.doors).toContain("chat");
  });
});

describe("who registered an operation", () => {
  it("must be core or a plugin with a name", async () => {
    const problems = await refusal({
      core: [],
      plugins: [
        {
          name: "",
          owns: SEO_OWNS,
          operations: [
            readOperation({ id: "seo.audit", command: ["seo", "audit"] }),
          ],
        },
      ],
    });
    expect(problems).toEqual([
      'Operations were registered by a plugin with no name: {"kind":"plugin","name":""}',
    ]);
  });
});

describe("a plugin whose operations are not a list", () => {
  it.each([{}, undefined])(
    "is refused by name when they are %j",
    async operations => {
      const problems = await refusal({
        core: [],
        plugins: [
          {
            name: SEO_PLUGIN,
            owns: SEO_OWNS,
            operations: operations as unknown as OperationDefinition[],
          },
        ],
      });
      expect(problems).toEqual([
        `plugin "${SEO_PLUGIN}" registered operations that are not a list: ${JSON.stringify(operations) ?? "undefined"}`,
      ]);
    }
  );
});

describe("a schema made as a plain object", () => {
  it("is kept as given, even when its marker is not enumerable", async () => {
    const parsed = { "~standard": undefined as unknown };
    Object.defineProperty(parsed, "~standard", {
      enumerable: false,
      value: {
        version: 1,
        vendor: "handmade",
        validate: (value: unknown) => ({ value }),
      },
    });
    const input = parsed as unknown as OperationDefinition["input"];
    const list = await assembleOperationList({
      core: [readOperation({ input })],
    });
    expect(list.byId("posts.list")?.input).toBe(input);
  });
});

describe("a schema that throws instead of answering", () => {
  it("is refused with the operation named", async () => {
    const throwing = {
      "~standard": {
        version: 1 as const,
        vendor: "handmade",
        validate: () => {
          throw new Error("this schema cannot read numbers");
        },
      },
    };
    const problems = await refusal({
      core: [readOperation({ input: throwing })],
    });
    expect(problems).toEqual([
      'Operation "posts.list" from core: its example "The first ten posts" could not be checked: this schema cannot read numbers',
    ]);
  });
});

describe("the list's view of an operation", () => {
  it("does not change when the declarer changes its own object afterwards", async () => {
    const declared = readOperation();
    const list = await assembleOperationList({ core: [declared] });

    (declared.doors as Door[]).push("deploy");
    (declared.effects as { destroys: boolean }).destroys = true;
    (declared.examples[0] as { summary: string }).summary = "changed";

    const listedOp = list.byId("posts.list");
    expect(listedOp?.doors).toEqual(["local", "site"]);
    expect(listedOp?.effects.destroys).toBe(false);
    expect(listedOp?.examples[0].summary).toBe("The first ten posts");
    // The schemas are the declarer's own: the list calls them, never edits.
    expect(listedOp?.input).toBe(declared.input);
  });

  it("cannot be changed through the list either", async () => {
    const list = await assembleOperationList({ core: [readOperation()] });
    const doors = list.byId("posts.list")?.doors as Door[];
    expect(() => doors.push("deploy")).toThrow(TypeError);
    expect(list.byId("posts.list")?.doors).toEqual(["local", "site"]);
  });
});

describe("plain JavaScript that a check could stumble on", () => {
  it("refuses a hole in a list of raise rules", async () => {
    const rule = {
      when: "always",
      level: "critical" as const,
      applies: () => true,
    };
    // A hand-written array literal such as `[, rule]` leaves this hole.
    const sparse: unknown[] = [];
    sparse[1] = rule;
    const problems = await refusal({
      core: [writeOperation({ raise: sparse as OperationDefinition["raise"] })],
    });
    expect(problems).toEqual([
      'Operation "posts.publish" from core: a raise rule is not an object',
    ]);
  });

  it.each([
    [1n, "1n"],
    [
      (() => {
        const loop: Record<string, unknown> = {};
        loop.self = loop;
        return loop;
      })(),
      "[object Object]",
    ],
  ])(
    "quotes a mark JSON can't write (%s) instead of failing",
    async (mark, shown) => {
      const problems = await refusal({
        core: [
          {
            ...writeOperation(),
            printsSecret: mark as unknown as true,
          },
        ],
      });
      expect(problems).toEqual([
        `Operation "posts.publish" from core: its secret mark is ${shown}; it may only be true, or left out`,
      ]);
    }
  );

  it.each([
    [{}, "{}"],
    [null, "null"],
  ])(
    "refuses a schema that answers an example with %j",
    async (answer, shown) => {
      const odd = {
        "~standard": {
          version: 1 as const,
          vendor: "handmade",
          validate: () => answer,
        },
      };
      const problems = await refusal({
        core: [
          readOperation({
            input: odd as unknown as OperationDefinition["input"],
          }),
        ],
      });
      expect(problems).toEqual([
        `Operation "posts.list" from core: its input schema answered example "The first ten posts" with ${shown}, which is neither a parsed value nor a list of issues`,
      ]);
    }
  );
});

describe("data shaped like a schema marker", () => {
  it("is copied like any other data, not kept as given", async () => {
    const example = {
      summary: "Marker-shaped",
      input: { "~standard": "value" },
    };
    const declared = readOperation({
      input: z.object({ "~standard": z.string() }),
      examples: [example],
    });
    const list = await assembleOperationList({ core: [declared] });
    example.input["~standard"] = "changed";
    expect(list.byId("posts.list")?.examples[0].input).toEqual({
      "~standard": "value",
    });
  });
});

describe("finding an operation by its command words", () => {
  it("keeps each word a word", async () => {
    const list = await assembleOperationList({ core: [readOperation()] });
    expect(list.byCommand(["posts", "list"])?.id).toBe("posts.list");
    expect(list.byCommand(["posts list"])).toBeUndefined();
  });
});

describe("old names with the colons today's commands use", () => {
  it("are accepted as old names and found by their words", async () => {
    const list = await assembleOperationList({
      core: [
        readOperation({
          id: "migrations.status",
          command: ["migrations", "status"],
          aliases: [
            {
              command: ["migrate:status"],
              addedIn: "0.0.2-alpha.90",
              removableFrom: "0.1.0",
            },
          ],
        }),
      ],
    });
    expect(list.byCommand(["migrate:status"])?.id).toBe("migrations.status");
  });

  it("are still refused as a command's own words", async () => {
    const problems = await refusal({
      core: [
        readOperation({ id: "migrations.status", command: ["migrate:status"] }),
      ],
    });
    expect(problems).toEqual([
      'Operation "migrations.status" from core: its command word "migrate:status" is not lower case letters, digits and inner hyphens',
    ]);
  });
});

describe("a command word that is not text", () => {
  it("is refused by name rather than failing the check", async () => {
    const problems = await refusal({
      core: [
        readOperation({
          command: ["posts", Symbol("list") as unknown as string],
        }),
      ],
    });
    expect(problems).toEqual([
      'Operation "posts.list" from core: its command word Symbol(list) is not lower case letters, digits and inner hyphens',
    ]);
  });
});

describe("a raise rule that answers later", () => {
  it("is refused at registration", async () => {
    const problems = await refusal({
      core: [
        writeOperation({
          raise: [
            {
              when: "looked up",
              level: "critical",
              applies: async () => false,
            },
          ] as unknown as OperationDefinition["raise"],
        }),
      ],
    });
    expect(problems).toEqual([
      'Operation "posts.publish" from core: its raise rule "looked up" answers later; applies() must answer yes or no at once',
    ]);
  });
});

describe("more plain JavaScript a check could stumble on", () => {
  it("refuses plugins that are not a list", async () => {
    const problems = await refusal({
      core: [],
      plugins: {} as unknown as OperationListSources["plugins"],
    });
    expect(problems).toEqual(["The plugins given are not a list"]);
  });

  it("refuses a plugin entry that is not an object", async () => {
    const problems = await refusal({
      core: [],
      plugins: [null] as unknown as OperationListSources["plugins"],
    });
    expect(problems).toEqual(["Plugin entry 1 is not an object"]);
  });

  it("refuses an exit code that is a symbol, with no meaning, by name", async () => {
    const odd = [
      { code: Symbol("two") },
    ] as unknown as OperationDefinition["exitCodes"];
    const problems = await refusal({
      core: [readOperation({ exitCodes: odd })],
    });
    expect(problems).toEqual([
      'Operation "posts.list" from core: its exit code Symbol(two) is not a whole number from 0 to 255',
      'Operation "posts.list" from core: its exit code Symbol(two) has no meaning',
    ]);
  });

  it("refuses a schema with no vendor", async () => {
    const noVendor = {
      "~standard": { version: 1, validate: (value: unknown) => ({ value }) },
    } as unknown as OperationDefinition["input"];
    const problems = await refusal({
      core: [readOperation({ input: noVendor })],
    });
    expect(problems).toEqual([
      'Operation "posts.list" from core: its input schema is not a Standard Schema',
    ]);
  });

  it.each([
    [
      "throws a value with no prototype",
      () => {
        throw Object.create(null);
      },
      'its example "The first ten posts" could not be checked: {}',
    ],
    [
      "gives an issue whose message has no prototype",
      () => ({ issues: [{ message: Object.create(null) }] }),
      'its example "The first ten posts" does not parse against its input schema: {}',
    ],
  ])(
    "names the operation when its schema %s",
    async (_what, validate, refusalText) => {
      const odd = {
        "~standard": { version: 1, vendor: "handmade", validate },
      } as unknown as OperationDefinition["input"];
      const problems = await refusal({ core: [readOperation({ input: odd })] });
      expect(problems).toEqual([
        `Operation "posts.list" from core: ${refusalText}`,
      ]);
    }
  );

  it("refuses a permission with nothing after its action", async () => {
    const problems = await refusal({
      core: [
        readOperation({ permission: { kind: "permission", name: "read-" } }),
      ],
    });
    expect(problems).toEqual([
      'Operation "posts.list" from core: its permission "read-" is not spelled as permissions are stored (<action>-<slug>, as read-posts)',
    ]);
  });

  it.each([
    ["toolName", 42, "its toolName is 42, not text"],
    ["docs", [], "its docs is [], not text"],
  ])("refuses a %s that is not text", async (key, value, refusalText) => {
    const problems = await refusal({
      core: [
        { ...readOperation(), [key]: value } as unknown as OperationDefinition,
      ],
    });
    expect(problems).toEqual([
      `Operation "posts.list" from core: ${refusalText}`,
    ]);
  });

  // The version `--json` names its result's shape by: a whole number from 1,
  // so `nextly.<id>/<version>` is never `/0`, `/1.5` or `/undefined`.
  it.each([
    [
      "missing",
      undefined,
      "its version is undefined, not a whole number from 1",
    ],
    ["zero", 0, "its version is 0, not a whole number from 1"],
    ["a fraction", 1.5, "its version is 1.5, not a whole number from 1"],
    ["text", "1", 'its version is "1", not a whole number from 1'],
  ])("refuses a version that is %s", async (_what, version, refusalText) => {
    const problems = await refusal({
      core: [{ ...readOperation(), version } as unknown as OperationDefinition],
    });
    expect(problems).toEqual([
      `Operation "posts.list" from core: ${refusalText}`,
    ]);
  });
});

describe("old agent tool names", () => {
  /** The list's refusal of `posts.list` declaring `toolNameAliases`. */
  const refusedFor = (toolNameAliases: unknown) =>
    refusal({
      core: [
        {
          ...readOperation(),
          toolNameAliases,
        } as unknown as OperationDefinition,
      ],
    });

  it("refuses a value that is not a list", async () => {
    expect(await refusedFor("find_posts")).toEqual([
      'Operation "posts.list" from core: its old agent tool names are "find_posts", not a list',
    ]);
  });

  it("refuses an old name without its name or releases", async () => {
    expect(await refusedFor([{ name: "find_posts" }])).toEqual([
      'Operation "posts.list" from core: an old agent tool name does not say its name, the release that added it and the earliest that may remove it',
    ]);
  });

  it("refuses a release that is not a version", async () => {
    expect(
      await refusedFor([
        { name: "find_posts", addedIn: "soon", removableFrom: "0.2.0" },
      ])
    ).toEqual([
      'Operation "posts.list" from core: its old agent tool name "find_posts" names "soon" as a release, which is not a version',
    ]);
  });

  it.each([
    ["the same release", "0.1.0", "0.1.0"],
    ["a later patch of it", "0.1.0", "0.1.5"],
    ["an earlier release", "0.2.0", "0.1.0"],
  ])(
    "refuses removing it sooner than one minor release on: %s",
    async (_what, addedIn, removableFrom) => {
      expect(
        await refusedFor([{ name: "find_posts", addedIn, removableFrom }])
      ).toEqual([
        `Operation "posts.list" from core: its old agent tool name "find_posts" may be removed from ${removableFrom}, less than one minor release after ${addedIn}`,
      ]);
    }
  );

  it("accepts one kept for at least one minor release", async () => {
    const list = await assembleOperationList({
      core: [
        readOperation({
          toolNameAliases: [
            { name: "find_posts", addedIn: "0.1.3", removableFrom: "0.2.0" },
          ],
        }),
      ],
    });
    expect(list.byId("posts.list")?.toolNameAliases).toEqual([
      { name: "find_posts", addedIn: "0.1.3", removableFrom: "0.2.0" },
    ]);
  });
});

describe("the releases an old name is kept for", () => {
  /** The list's refusal of `posts.publish` declaring the old name `publish` with these releases. */
  const refusedFor = (addedIn: string, removableFrom: string) =>
    refusal({
      core: [
        writeOperation({
          aliases: [{ command: ["publish"], addedIn, removableFrom }],
        }),
      ],
    });

  /** The list's answer for those releases: the operation listed, or the refusal. */
  const kept = async (addedIn: string, removableFrom: string) =>
    (
      await assembleOperationList({
        core: [
          writeOperation({
            aliases: [{ command: ["publish"], addedIn, removableFrom }],
          }),
        ],
      })
    ).byId("posts.publish")?.aliases;

  it("refuses a release that is not a version", async () => {
    expect(await refusedFor("soon", "0.2.0")).toEqual([
      'Operation "posts.publish" from core: its old name "nextly publish" names "soon" as a release, which is not a version',
    ]);
    expect(await refusedFor("0.1.0", "later")).toEqual([
      'Operation "posts.publish" from core: its old name "nextly publish" names "later" as a release, which is not a version',
    ]);
  });

  it.each([
    ["the same release", "0.1.0", "0.1.0", "0.1.3"],
    ["two patches on", "0.1.0", "0.1.2", "0.1.3"],
    ["an earlier release", "0.2.0", "0.1.9", "0.2.3"],
    ["two betas on", "0.1.0-beta.4", "0.1.0-beta.6", "0.1.0-beta.7"],
  ])(
    "refuses removing it sooner than three releases after its rename: %s",
    async (_what, addedIn, removableFrom, earliest) => {
      expect(await refusedFor(addedIn, removableFrom)).toEqual([
        `Operation "posts.publish" from core: its old name "nextly publish" may be removed from ${removableFrom}, before ${earliest}: an old name is kept until the first beta and for at least three releases after the one that renamed it (${addedIn})`,
      ]);
    }
  );

  // Three alpha releases can come within days, so an old name added in an alpha also stays until
  // the first beta, which comes later than three alphas.
  it("refuses removing an alpha's old name before the first beta, however many alphas on", async () => {
    expect(await refusedFor("0.0.2-alpha.90", "0.0.2-alpha.120")).toEqual([
      'Operation "posts.publish" from core: its old name "nextly publish" may be removed from 0.0.2-alpha.120, before 0.0.2-beta.0: an old name is kept until the first beta and for at least three releases after the one that renamed it (0.0.2-alpha.90)',
    ]);
  });

  it.each([
    ["three patches on", "0.1.0", "0.1.3"],
    ["a later minor", "0.1.0", "0.2.0"],
    ["the first beta after an alpha", "0.0.2-alpha.90", "0.0.2-beta.0"],
    ["a later stable release after an alpha", "0.0.2-alpha.90", "0.1.0"],
    ["three betas on", "0.1.0-beta.4", "0.1.0-beta.7"],
  ])(
    "keeps an old name kept long enough: %s",
    async (_what, addedIn, removableFrom) => {
      expect(await kept(addedIn, removableFrom)).toEqual([
        { command: ["publish"], addedIn, removableFrom },
      ]);
    }
  );
});

describe("what the list copies", () => {
  it("copies a declaration made as a class instance", async () => {
    class Declared {
      readonly doors: string[] = ["local", "site"];
    }
    const declared = Object.assign(new Declared(), readOperation(), {
      doors: ["local", "site"],
    }) as unknown as OperationDefinition;
    const list = await assembleOperationList({ core: [declared] });
    (declared.doors as Door[]).push("deploy");
    expect(list.byId("posts.list")?.doors).toEqual(["local", "site"]);
  });

  it("copies data that carries a schema-like marker, outside the schemas", async () => {
    const effects = {
      destroys: false,
      idempotent: true,
      outside: false,
      spendsAi: false,
      "~standard": { version: 1, vendor: "x", validate: () => ({ value: 1 }) },
    };
    const list = await assembleOperationList({
      core: [readOperation({ effects })],
    });
    effects.destroys = true;
    expect(list.byId("posts.list")?.effects.destroys).toBe(false);
  });

  it("keeps an own __proto__ key in an example as a key", async () => {
    const input: unknown = JSON.parse('{"limit": 10, "__proto__": {"x": 1}}');
    const list = await assembleOperationList({
      core: [readOperation({ examples: [{ summary: "From JSON", input }] })],
    });
    const copied = list.byId("posts.list")?.examples[0].input;
    expect(Object.hasOwn(copied as object, "__proto__")).toBe(true);
  });
});

describe("values plain JavaScript can still slip past a message", () => {
  it("quotes a door that is a symbol on a project operation", async () => {
    const problems = await refusal({
      core: [
        readOperation({
          id: "types.check",
          command: ["types", "check"],
          doors: ["local", Symbol("site") as unknown as Door],
          permission: {
            kind: "project",
            reason: "Writes a file in the project.",
          },
        }),
      ],
    });
    expect(problems).toEqual([
      'Operation "types.check" from core: its door Symbol(site) is not one of local, deploy, site, chat',
      'Operation "types.check" from core: a project operation runs only on local, not Symbol(site)',
    ]);
  });
});

describe("a nested fact declared as a class instance", () => {
  it("is listed as frozen plain data, so changing it afterwards changes nothing listed", async () => {
    class Effects {
      destroys = false;
      idempotent = true;
      outside = false;
      spendsAi = false;
    }
    const effects = new Effects();
    const list = await assembleOperationList({
      core: [readOperation({ effects })],
    });
    effects.destroys = true;
    const listed = list.byId("posts.list")?.effects;
    expect(listed).toEqual({
      destroys: false,
      idempotent: true,
      outside: false,
      spendsAi: false,
    });
    // The fact itself, not a stand-in sharing the declarer's class: frozen, and plain.
    expect(Object.isFrozen(listed)).toBe(true);
    expect(Object.getPrototypeOf(listed)).toBe(Object.prototype);
  });
});

/**
 * The values a declaration carries rather than states: examples, which are
 * parsed by the operation's input schema and shown in the reference, and raise
 * rules, whose `applies` the run calls. A copy of an object that keeps its data
 * in internal slots or private fields (a Date, a Map, a Set, a typed array, a
 * class with `#fields`) answers nothing, so these keep such objects as given.
 */
describe("values a declaration carries keep working once listed", () => {
  it("a raise rule holding a Set still answers", async () => {
    // An object literal, so the list copies it; its Set is read through
    // `this`, so the copy must still hold the Set itself.
    const rule = {
      when: "a post in a listed set",
      level: "critical" as const,
      ids: new Set(["1"]),
      applies(run: OperationRun<{ id?: unknown }>): boolean {
        return this.ids.has(String(run.input.id));
      },
    };
    const list = await assembleOperationList({
      core: [writeOperation({ raise: [rule] })],
    });
    const op = list.byId("posts.publish");
    expect(op && levelForRun(op, { input: { id: "1" } }).level).toBe(
      "critical"
    );
  });

  it("a raise rule that is a class with a private field still answers", async () => {
    class OverLimit {
      readonly #limit = 5;
      readonly when = "more than five";
      readonly level = "critical" as const;
      applies(run: { input: { n?: unknown } }): boolean {
        return Number(run.input.n) > this.#limit;
      }
    }
    const list = await assembleOperationList({
      core: [writeOperation({ raise: [new OverLimit()] })],
    });
    const op = list.byId("posts.publish");
    expect(op && levelForRun(op, { input: { n: 9 } }).level).toBe("critical");
  });

  it("an example holding a Date is checked by its schema and shown as a date", async () => {
    const list = await assembleOperationList({
      core: [
        readOperation({
          input: z.object({ since: z.date() }),
          examples: [{ summary: "Since", input: { since: new Date(0) } }],
        }),
      ],
    });
    const examples = list.byId("posts.list")?.examples;
    expect(JSON.stringify(examples)).toBe(
      '[{"summary":"Since","input":{"since":"1970-01-01T00:00:00.000Z"}}]'
    );
  });

  it("an example holding a Map or a typed array is checked by its schema", async () => {
    const list = await assembleOperationList({
      core: [
        readOperation({
          input: z.object({
            counts: z.map(z.string(), z.number()),
            bytes: z.instanceof(Uint8Array),
          }),
          examples: [
            {
              summary: "Counts",
              input: {
                counts: new Map([["a", 1]]),
                bytes: new Uint8Array([1, 2]),
              },
            },
          ],
        }),
      ],
    });
    const input = list.byId("posts.list")?.examples[0].input as {
      counts: Map<string, number>;
      bytes: Uint8Array;
    };
    expect(input.counts.get("a")).toBe(1);
    expect(input.bytes.length).toBe(2);
  });
});

describe("the flags an operation keeps for work it no longer does", () => {
  const refuses = () => Promise.resolve(new Error("that work moved"));

  it("takes a list of flags as a command line declares them, with a refusal", async () => {
    const list = await assembleOperationList({
      core: [
        {
          ...writeOperation(),
          retiredFlags: {
            flags: ["--force-unlock", "-f, --force", "--target <name>"],
            refusal: refuses,
          },
        },
      ],
    });
    expect(list.operations.map(op => op.id)).toEqual(["posts.publish"]);
  });

  it.each([
    [[], "[]"],
    [["force"], '["force"]'],
    [["--force", ""], '["--force",""]'],
  ])("refuses the flags %j", async (flags, shown) => {
    const problems = await refusal({
      core: [
        { ...writeOperation(), retiredFlags: { flags, refusal: refuses } },
      ],
    });
    expect(problems).toEqual([
      `Operation "posts.publish" from core: its retired flags are ${shown}, not a list of flags such as "--force-unlock"`,
    ]);
  });

  it("refuses a flag named twice, and flags with no refusal", async () => {
    const problems = await refusal({
      core: [
        {
          ...writeOperation(),
          retiredFlags: {
            flags: ["--force", "--force"],
            refusal: undefined as unknown as typeof refuses,
          },
        },
      ],
    });
    expect(problems).toEqual([
      'Operation "posts.publish" from core: it names one retired flag twice',
      'Operation "posts.publish" from core: its retired flags name no refusal to end a run with',
    ]);
  });
});

describe("a secret input on an operation with a dry run", () => {
  /** A key-saving operation whose key field is `key`, with a dry run. */
  const saving = (key: z.ZodString) =>
    writeOperation({
      id: "widgets.keys-save",
      command: ["widgets", "keys-save"],
      input: z.object({ provider: z.string(), key }),
      examples: [
        {
          summary: "Save a key",
          input: {
            provider: "openai",
            key: "EXAMPLE-VALUE-NOT-A-KEY-0000000000",
          },
        },
      ],
      dryRun: true,
      secretInputs: [{ field: "key", env: "WIDGETS_KEY" }],
    });

  it("is refused where its schema refuses what a dry run sends in its place, which would refuse every dry run", async () => {
    // The example's own key parses; only the dry run's placeholder (23 characters) is too short.
    const problems = await refusal({ core: [saving(z.string().min(32))] });
    expect(problems).toEqual([
      'Operation "widgets.keys-save" from core: its secret inputs ("key") refuse "(not read on a dry run)", what a dry run sends in their place (checked with example "Save a key"), so every dry run of it would be refused',
    ]);
  });

  it("is listed where its schema takes the placeholder", async () => {
    const list = await assembleOperationList({
      core: [saving(z.string().min(1).max(1_000))],
    });
    expect(list.byId("widgets.keys-save")).toBeDefined();
  });
});
