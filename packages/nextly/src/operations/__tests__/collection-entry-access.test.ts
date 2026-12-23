/**
 * The access step and the list's check for an operation judged on the collection its input names
 * (`collection-entry`), beside what the database-backed suite covers:
 *
 * - the permission asked is the one for the declared action on the collection the parsed input
 *   names, asked through `holds`, and a refusal names exactly that permission;
 * - input that names no collection, or one no permission could be spelled from, is refused
 *   before anyone is asked;
 * - a declaration outside core's `versions.` operations is refused at the access step, whatever
 *   the person holds, and by the list's check when it is assembled; so is an action other than
 *   read or update.
 *
 * What separates a correct path from a plausible broken one: a fixed permission asked whatever the
 * input says (the `update-posts` holder would be refused on `pages`, or let through on it), trust
 * granted by the declaration alone (a plugin's operation judged this way), and a permission spelled
 * from whatever text the input carries.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { CliError } from "../../cli/errors/cli-error";
import type { OperationDefinition, OperationEffects } from "../definition";
import { accessFor } from "../run/access";
import type { RunCaller } from "../run/request";
import { VERSIONS_OPERATIONS } from "../core/versions";
import {
  isStoredPermission,
  MAX_PERMISSION_NAME_LENGTH,
  operationListProblems,
} from "../start-up-checks";

import { writeOperation } from "./fixtures";

const PLAIN: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

const RESTORES = {
  kind: "collection-entry",
  action: "update",
  reason: "Restoring writes the draft of the collection the input names.",
} as const;

/** A person who holds exactly `held`, with every permission asked recorded. */
function holding(...held: string[]) {
  const holds = vi.fn((name: string) => Promise.resolve(held.includes(name)));
  const caller: RunCaller = {
    kind: "person",
    person: { id: "u1", name: "Ed" },
    holds,
    isSuperAdmin: () => Promise.resolve(false),
  };
  return { caller, holds };
}

/** The operation as the access step reads it. */
function accessed(id: string, source: OperationDefinition["source"]) {
  return {
    id,
    command: id.split("."),
    source,
    permission: RESTORES,
    effects: PLAIN,
  };
}

const CORE_RESTORE = accessed("versions.restore", { kind: "core" });

/** The refusal's code and what it says, or undefined where it was allowed. */
function refusalOf(answer: Awaited<ReturnType<typeof accessFor>>) {
  if (answer.kind !== "refused") return undefined;
  const error = answer.error;
  return error instanceof CliError
    ? { code: error.code, what: error.what }
    : { code: "not a CliError", what: "" };
}

describe("the access step, for an operation judged on the collection its input names", () => {
  it("asks for the action's permission on the collection the input names, and names it when refused", async () => {
    const { caller, holds } = holding("update-posts");

    const allowed = await accessFor(CORE_RESTORE, "local", caller, {
      input: { collection: "posts", id: "1", version: "2" },
    });
    expect(allowed).toMatchObject({
      kind: "allowed",
      access: { kind: "person", person: { id: "u1" } },
    });

    const refused = await accessFor(CORE_RESTORE, "local", caller, {
      input: { collection: "pages", id: "1", version: "2" },
    });
    expect(refusalOf(refused)).toEqual({
      code: "ACTING_PERSON_NOT_PERMITTED",
      what: expect.stringContaining("it needs `update-pages`."),
    });
    expect(holds.mock.calls.map(([name]) => name)).toEqual([
      "update-posts",
      "update-pages",
    ]);
  });

  it("refuses input that names no collection, or one no permission is spelled from, asking no one", async () => {
    const { caller, holds } = holding("update-posts");
    for (const input of [
      { id: "1" },
      { collection: "", id: "1" },
      { collection: "Posts Table", id: "1" },
      { collection: 7, id: "1" },
      undefined,
    ]) {
      const answer = await accessFor(CORE_RESTORE, "local", caller, {
        input,
      });
      expect(answer.kind, JSON.stringify(input)).toBe("refused");
    }
    expect(holds).not.toHaveBeenCalled();
  });

  it("refuses one that is not core's own versions operation, whatever the person holds", async () => {
    const { caller, holds } = holding("update-posts");
    for (const op of [
      accessed("versions.restore", {
        kind: "plugin",
        name: "@nextlyhq/plugin-seo",
      }),
      accessed("posts.restore", { kind: "core" }),
    ]) {
      const answer = await accessFor(op, "local", caller, {
        input: { collection: "posts", id: "1" },
      });
      expect(answer.kind, op.id).toBe("refused");
    }
    expect(holds).not.toHaveBeenCalled();
  });
});

describe("the list's check, for an operation judged on the collection its input names", () => {
  /** A restore declared by `source` with `permission`, as plain JavaScript could declare it. */
  function restore(id: string, permission: unknown): OperationDefinition {
    return {
      ...writeOperation({
        id,
        command: id.split("."),
        input: z.object({ collection: z.string(), id: z.string() }),
        examples: [
          { summary: "One entry", input: { collection: "posts", id: "1" } },
        ],
        permission: RESTORES,
        positional: ["collection", "id"],
      }),
      permission,
    } as OperationDefinition;
  }

  async function problemsOf(
    op: OperationDefinition,
    source: OperationDefinition["source"]
  ): Promise<string[]> {
    return operationListProblems([{ source, operations: [{ ...op, source }] }]);
  }

  it("lets only core's own versions operations declare it", async () => {
    expect(
      await problemsOf(restore("versions.restore", RESTORES), { kind: "core" })
    ).toEqual([]);
    for (const [id, source] of [
      ["versions.restore", { kind: "plugin", name: "@nextlyhq/plugin-seo" }],
      ["posts.restore", { kind: "core" }],
    ] as const) {
      const problems = await problemsOf(restore(id, RESTORES), source);
      expect(problems.join("\n"), id).toContain(
        "judged on the collection its input names (collection-entry)"
      );
    }
  });

  it("refuses one that takes no `collection` word, which the access step reads", async () => {
    const { positional: _words, ...wordless } = restore(
      "versions.restore",
      RESTORES
    );
    const problems = await problemsOf(wordless as OperationDefinition, {
      kind: "core",
    });
    expect(problems.join("\n")).toContain("takes no `collection` word");
  });

  it("refuses an action other than read or update, and a missing reason", async () => {
    const deleting = await problemsOf(
      restore("versions.restore", { ...RESTORES, action: "delete" }),
      { kind: "core" }
    );
    expect(deleting.join("\n")).toContain(
      'its collection-entry action "delete" is neither read nor update'
    );
    const unexplained = await problemsOf(
      restore("versions.restore", { kind: "collection-entry", action: "read" }),
      { kind: "core" }
    );
    expect(unexplained.join("\n")).toContain("gives no reason");
  });
});

describe("core's versions operations, for the access step", () => {
  it("take only a collection that spells a stored permission, refusing a longer one at the input", async () => {
    const longest = "c".repeat(MAX_PERMISSION_NAME_LENGTH - "update-".length);
    for (const op of VERSIONS_OPERATIONS) {
      const action =
        op.permission.kind === "collection-entry" ? op.permission.action : "";
      expect(isStoredPermission(`${action}-${longest}`), op.id).toBe(true);
      // Each versions example is an object of its input's fields.
      const example = op.examples[0].input as Record<string, unknown>;
      const input = { ...example, collection: `${longest}c` };
      const parsed = await op.input["~standard"].validate(input);
      expect("issues" in parsed && parsed.issues, op.id).toBeTruthy();
    }
  });
});
