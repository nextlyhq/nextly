/**
 * An operation judged on the collection or Single its input names (`entity`), at the run path's
 * access step, with a fixture operation of each action:
 *
 * - someone who holds the permission on what the input names runs it; someone who lacks it is
 *   refused with exit 2, the permission named, with nothing of the operation called;
 * - a refusal for a name the site has and for one it doesn't is the same answer, byte for byte
 *   apart from the name;
 * - someone who holds every permission is told that a name is none of the site's, and a run on one
 *   never goes ahead on that permission;
 * - input that names neither, both, or something that is not a slug is refused, asking nothing;
 * - only core's own `content.` and `trash.` operations are judged this way, whatever a
 *   declaration that reached the step another way says.
 *
 * What separates a correct step from a plausible broken one: one that words "not yours" and "not
 * there" apart for someone without the permission tells them which names exist; one that reads any
 * answer but a refusal as a yes lets a super-admin's run through on a name the site doesn't have;
 * one that takes the first field it finds judges `posts` for a run that works on `site-settings`.
 * In which order each door asks is `entity-access.integration.test.ts`'s.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { CliError } from "../../cli/errors/cli-error";
import {
  ENTITY_PERMISSION_ACTIONS,
  type EntityPermissionAction,
  type OperationDefinition,
} from "../definition";
import { assembleOperationList, type ListedOperation } from "../list";
import { accessFor } from "../run/access";
import { LOCAL_AND_DEPLOY_APPROVALS } from "../run/approval";
import type {
  EntityAnswer,
  EntityKind,
  OperationRunOutcome,
  RunCaller,
} from "../run/request";

import { readOperation } from "./fixtures";
import { DEPLOYMENT, NO_ONE, NO_ROWS, spiesOf } from "./run-fixtures";

/** What the stand-in site has. */
const SITE = {
  posts: "collection",
  secrets: "collection",
  "site-settings": "single",
} as const;

/** The input as loose as a schema can be, so the access step alone judges what it names. */
const ANY_INPUT = z.record(z.string(), z.unknown());

/** An operation that does `action` to what its input names, with spies as its own code. */
function entityOperation(
  action: EntityPermissionAction = "read",
  more: Partial<OperationDefinition> = {}
): OperationDefinition {
  return readOperation({
    id: `content.${action}`,
    command: ["content", action],
    input: ANY_INPUT,
    examples: [{ summary: "The posts", input: { collection: "posts" } }],
    permission: {
      kind: "entity",
      action,
      reason: "Needs the permission on the collection or Single it names.",
    },
    plan: undefined,
    run: vi.fn(() => Promise.resolve({ items: [] })),
    ...more,
  });
}

/** A person holding `held`, or every permission there could be, with what was asked of them. */
function person(held: readonly string[] | "everything") {
  return {
    kind: "person",
    person: { id: "ed", name: "Ed" },
    holds: vi.fn((permission: string) =>
      Promise.resolve(held === "everything" || held.includes(permission))
    ),
    isSuperAdmin: vi.fn(() => Promise.resolve(held === "everything")),
    mayOnEntity: vi.fn(
      (
        action: EntityPermissionAction,
        { kind, slug }: { kind: EntityKind; slug: string }
      ): Promise<EntityAnswer> => {
        if (held !== "everything" && !held.includes(`${action}-${slug}`)) {
          return Promise.resolve({ kind: "lacks-permission" });
        }
        const found = Object.hasOwn(SITE, slug)
          ? SITE[slug as keyof typeof SITE]
          : null;
        return Promise.resolve(
          found === kind ? { kind: "may" } : { kind: "not-found", found }
        );
      }
    ),
  } satisfies RunCaller;
}

/** A run of `op` on `input` as `caller`, through the local door of a list holding it alone. */
async function ask(
  op: OperationDefinition,
  input: unknown,
  caller: RunCaller
): Promise<OperationRunOutcome> {
  const list = await assembleOperationList({ core: [op] });
  return list.run(
    { operation: op.id, input, door: "local", caller },
    { activity: NO_ROWS, approval: LOCAL_AND_DEPLOY_APPROVALS }
  );
}

/** Everything a refusal says, as its text and its JSON carry it. */
function refusalOf(outcome: OperationRunOutcome) {
  if (!(outcome.error instanceof CliError)) throw new Error("no CLI refusal");
  const { code, what, why, next, publicMessage, publicData, logContext } =
    outcome.error;
  return {
    status: outcome.status,
    exitCode: outcome.exitCode,
    result: outcome.result,
    code,
    what,
    why,
    next,
    publicMessage,
    publicData,
    logContext,
  };
}

describe("a run judged on the collection or Single it names", () => {
  it.each([
    [{ collection: "posts" }, "read-posts", "collection", "posts"],
    [
      { single: "site-settings" },
      "read-site-settings",
      "single",
      "site-settings",
    ],
  ])("goes ahead for %j with %s", async (input, permission, kind, slug) => {
    const op = entityOperation();
    const ed = person([permission]);
    expect(await ask(op, input, ed)).toMatchObject({
      status: "done",
      exitCode: 0,
    });
    expect(ed.mayOnEntity.mock.calls).toEqual([["read", { kind, slug }]]);
    expect(spiesOf(op).run).toHaveBeenCalledTimes(1);
  });

  it.each(ENTITY_PERMISSION_ACTIONS)(
    "asks for the permission to %s, and no other action's",
    async action => {
      const op = entityOperation(action);
      const others = ENTITY_PERMISSION_ACTIONS.filter(a => a !== action);
      const refused = await ask(
        op,
        { collection: "posts" },
        person(others.map(other => `${other}-posts`))
      );
      expect(refusalOf(refused).what).toContain(`\`${action}-posts\``);
      expect(spiesOf(op).run).not.toHaveBeenCalled();

      const held = person([`${action}-posts`]);
      expect(await ask(op, { collection: "posts" }, held)).toMatchObject({
        status: "done",
      });
    }
  );

  it("is refused with exit 2 and the permission named, with none of the operation's code called", async () => {
    const plan = vi.fn(() =>
      Promise.resolve({ steps: ["Read"], triggers: [], target: {} })
    );
    const op = entityOperation("read", { plan });
    const refused = await ask(
      op,
      { collection: "secrets" },
      person(["read-posts"])
    );
    expect(refusalOf(refused)).toMatchObject({
      status: "refused",
      exitCode: 2,
      result: null,
      code: "ACTING_PERSON_NOT_PERMITTED",
      what: "Ed may not run `nextly content read` here: it needs `read-secrets`. Nothing was changed.",
    });
    expect(plan).not.toHaveBeenCalled();
    expect(spiesOf(op).run).not.toHaveBeenCalled();
  });
});

describe("a name the person may not work on", () => {
  it.each([
    ["collection", "secrets"],
    ["single", "site-settings"],
  ])(
    "is refused the same for a %s the site has and one it doesn't",
    async (field, existing) => {
      const ed = person(["read-posts"]);
      const [there, missing] = await Promise.all(
        [existing, "nosuch"].map(async slug =>
          JSON.stringify(
            refusalOf(await ask(entityOperation(), { [field]: slug }, ed))
          ).replaceAll(slug, "<slug>")
        )
      );
      expect(missing).toBe(there);
      expect(there).toContain("`read-<slug>`");
    }
  );

  it("is refused so for an answer that is none a door gives", async () => {
    const op = entityOperation();
    const ada = person("everything");
    ada.mayOnEntity.mockResolvedValue({
      kind: "yes",
    } as unknown as EntityAnswer);
    expect(
      refusalOf(await ask(op, { collection: "posts" }, ada))
    ).toMatchObject({ code: "ACTING_PERSON_NOT_PERMITTED", exitCode: 2 });
    expect(spiesOf(op).run).not.toHaveBeenCalled();
  });
});

describe("a name the site doesn't have", () => {
  it("is said to someone who holds every permission, and nothing runs", async () => {
    const op = entityOperation();
    const refused = await ask(
      op,
      { collection: "nosuch" },
      person("everything")
    );
    expect(refusalOf(refused)).toMatchObject({
      status: "refused",
      exitCode: 2,
      code: "INPUT_REFUSED",
      what: "`nextly content read` found no collection or Single named `nosuch`. Nothing was read or changed.",
    });
    expect(spiesOf(op).run).not.toHaveBeenCalled();
  });

  it.each([
    [{ single: "posts" }, "`posts` as a Single, and it is a collection"],
    [
      { collection: "site-settings" },
      "`site-settings` as a collection, and it is a Single",
    ],
  ])("covers one taken for the other kind: %j", async (input, says) => {
    const op = entityOperation();
    const refused = await ask(op, input, person("everything"));
    expect(refusalOf(refused)).toMatchObject({
      status: "refused",
      code: "INPUT_REFUSED",
      what: expect.stringContaining(says) as string,
    });
    expect(spiesOf(op).run).not.toHaveBeenCalled();
  });

  it("is never let through by a door that can't judge it", async () => {
    const op = entityOperation();
    const { mayOnEntity: _left, ...ed } = person("everything");
    await expect(ask(op, { collection: "posts" }, ed)).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
    });
    expect(spiesOf(op).run).not.toHaveBeenCalled();
  });
});

describe("input that names no one collection or Single", () => {
  const NEITHER = "its input names neither";
  const BOTH = "its input names both";
  const NOT_A_SLUG = "what its input names is not a slug";

  it.each<[unknown, string]>([
    [{}, NEITHER],
    [{ collection: undefined }, NEITHER],
    [{ collections: "posts" }, NEITHER],
    [{ collection: "posts", single: "site-settings" }, BOTH],
    [{ collection: "posts", single: null }, BOTH],
    [{ collection: "posts", single: "" }, BOTH],
    [{ collection: null }, NOT_A_SLUG],
    [{ collection: "" }, NOT_A_SLUG],
    [{ collection: ["posts"] }, NOT_A_SLUG],
    [{ collection: { slug: "posts" } }, NOT_A_SLUG],
    [{ collection: 1 }, NOT_A_SLUG],
    [{ collection: "Posts" }, NOT_A_SLUG],
    [{ collection: " posts" }, NOT_A_SLUG],
    [{ collection: "posts\n" }, NOT_A_SLUG],
    [{ collection: "posts,secrets" }, NOT_A_SLUG],
    [{ collection: "../posts" }, NOT_A_SLUG],
    [{ collection: "*" }, NOT_A_SLUG],
    // Each makes a name spelled as a stored permission is, from what is no slug.
    [{ collection: "-posts" }, NOT_A_SLUG],
    [{ collection: "_posts" }, NOT_A_SLUG],
    [{ collection: "1posts" }, NOT_A_SLUG],
    [{ collection: "posts-" }, NOT_A_SLUG],
    [{ collection: "p".repeat(100) }, NOT_A_SLUG],
  ])("is refused, asking nothing: %j", async (input, says) => {
    const op = entityOperation();
    const ada = person("everything");
    const refused = refusalOf(await ask(op, input, ada));
    expect(refused).toMatchObject({
      status: "refused",
      exitCode: 2,
      code: "INPUT_REFUSED",
      what: `\`nextly content read\` works on one collection or one Single, and ${says}. Nothing was read or changed.`,
    });
    expect(ada.holds).not.toHaveBeenCalled();
    expect(ada.mayOnEntity).not.toHaveBeenCalled();
    expect(spiesOf(op).run).not.toHaveBeenCalled();
  });

  it("is judged on the input the schema parsed, which the operation's code is given", async () => {
    const op = entityOperation("read", {
      input: z.object({
        collection: z.string().transform(slug => slug.toLowerCase()),
      }),
    });
    const ed = person(["read-posts"]);
    expect(await ask(op, { collection: "POSTS" }, ed)).toMatchObject({
      status: "done",
    });
    expect(ed.mayOnEntity.mock.calls).toEqual([
      ["read", { kind: "collection", slug: "posts" }],
    ]);
    expect(spiesOf(op).run.mock.calls[0][1]).toEqual({ collection: "posts" });
  });
});

describe("who is asked", () => {
  it.each<[string, RunCaller]>([
    ["no one, on a database with no administrator yet", NO_ONE],
    ["a person the door could not settle", { kind: "unresolved" }],
    ["a deployment", DEPLOYMENT],
  ])("refuses %s, naming that it needs a person", async (_who, caller) => {
    const op = entityOperation();
    expect(
      refusalOf(await ask(op, { collection: "posts" }, caller))
    ).toMatchObject({
      status: "refused",
      exitCode: 2,
      code: "OPERATION_NEEDS_PERSON",
    });
    expect(spiesOf(op).run).not.toHaveBeenCalled();
  });
});

describe("an operation that may not be judged this way", () => {
  /** What the access step answers `op`, handed to it without the list's own check. */
  async function unchecked(op: Partial<ListedOperation>) {
    const answer = await accessFor(
      { ...(entityOperation() as unknown as ListedOperation), ...op },
      "local",
      person("everything"),
      { input: { collection: "posts" } }
    );
    return answer.kind === "refused"
      ? { code: answer.error.code, what: answer.error.what }
      : answer.kind;
  }

  it.each<[string, Partial<ListedOperation>]>([
    [
      "a plugin's, under core's own ID",
      { source: { kind: "plugin", name: "@nextlyhq/plugin-seo" } },
    ],
    ["core's under another ID", { id: "posts.read" }],
    ["core's under an ID that only looks like one", { id: "contents.read" }],
    [
      "one whose action no stored permission names",
      {
        permission: {
          kind: "entity",
          action: "manage" as EntityPermissionAction,
          reason: "Another action.",
        },
      },
    ],
  ])(
    "is refused at the access step, whatever is held: %s",
    async (_case, op) => {
      expect(await unchecked(op)).toEqual({
        code: "OPERATION_NOT_TRUSTED",
        what: "`nextly content read` declares that it is judged on the collection or Single its input names (entity), and only Nextly's own content and trash operations may. Nothing was read or changed.",
      });
    }
  );

  it.each(["content.read", "trash.list"])(
    "is allowed for core's own %s (control)",
    async id => {
      expect(await unchecked({ id })).toBe("allowed");
    }
  );
});
