/**
 * The command line held to the permissions of the person it acts as, on every configured
 * dialect, with an editor chosen with `nextly whoami --set`:
 * - `workflow:stranded` lists only the parts of the collections the editor may read, where the
 *   administrator sees every one; a collection whose code-defined rule refuses the editor is not
 *   listed, though they hold its permission, as the admin would not show it;
 * - `workflow:move-stranded` is refused, moving nothing, while the editor lacks `update` on a
 *   collection in its scope, or its code-defined rule refuses them, and names the permission;
 * - `--as` may only repeat the editor, and is the editor when left out;
 * - a move the editor may make is recorded as the editor, the activity naming them.
 *
 * Driven through the functions the commands run (`strandedSeenBy`, `moverOf`,
 * `refuseMoveUnlessPermitted`, `moveStrandedReviewStates`), with the person `resolveActingPerson`
 * resolves for the editor's choice, as the gate hands it to them.
 */
import { rmSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../config";
import { defineWorkflow } from "../../domains/workflows/define-workflow";
import { workflowDefinitionHash } from "../../domains/workflows/hash";
import { registeredWorkflows } from "../../domains/workflows/registry";
import { moveStrandedReviewStates } from "../../domains/workflows/stranded-stages";
import {
  entry,
  giveRole,
  partOf,
  role,
  seedState,
  stateOf,
  workflowEvents,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import {
  moverOf,
  refuseMoveUnlessPermitted,
  strandedRunOn,
  strandedSeenBy,
} from "../commands/workflow-stranded";
import { resolveActingPerson } from "../local-owner/acting-person";
import { ownerKey, writeOwnerChoice } from "../local-owner/choice-store";
import { entityRulesOf } from "../local-owner/permitted";
import type { ResolvedPerson } from "../local-owner/person";

import {
  account,
  adapterOf,
  makeSuperAdmin,
  minute,
  newPlace,
} from "./helpers/local-people";

const desk = defineWorkflow({
  slug: "desk",
  label: "Desk",
  stages: [
    { name: "draft", label: "Draft" },
    { name: "approved", label: "Approved", allowsPublish: true },
  ],
  steps: [
    {
      name: "approve",
      label: "Approve",
      kind: "approve",
      from: "draft",
      to: "approved",
      primary: true,
    },
  ],
});
const HASH = workflowDefinitionHash(desk);
const drafts = { status: true, versions: { drafts: true } } as const;
/** This file's own table prefix, so its tables are never another file's. */
const TABLE_PREFIX = "loe_";

/** The collections the site declares, each attached to `desk`. */
const COLLECTIONS = [
  ...["posts", "pages"].map(slug =>
    defineCollection({
      slug,
      dbName: `${TABLE_PREFIX}${slug}`,
      ...drafts,
      workflow: desk,
      fields: [text({ name: "title" })],
    })
  ),
  // Its code-defined rules refuse everyone but a super-admin, whatever they hold.
  defineCollection({
    slug: "locked",
    dbName: `${TABLE_PREFIX}locked`,
    ...drafts,
    workflow: desk,
    access: { read: () => false, update: () => false },
    fields: [text({ name: "title" })],
  }),
];

let t: TestNextly | undefined;
const folders: string[] = [];

afterEach(async () => {
  await t?.destroy();
  t = undefined;
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  t = await createTestNextly({
    dialect,
    collections: COLLECTIONS,
  });
  return t;
}

/**
 * An administrator, Ada, made first; an editor, Ed, who may read posts, and with `canUpdate` also
 * update them; one post and one page each stranded in `archive`; and Ed chosen for the place.
 */
async function install(n: TestNextly, canUpdate: boolean) {
  await account(n, "ada", "Ada", minute(1));
  await makeSuperAdmin(n, "ada");
  await account(n, "ed", "Ed", minute(2));
  await giveRole(
    n,
    "ed",
    await role(n, "editor", [
      ["read", "posts"],
      // Held, and still refused by the collection's own rules.
      ["read", "locked"],
      ["update", "locked"],
      ...(canUpdate ? ([["update", "posts"]] as const) : []),
    ])
  );
  const post = await entry(n, "posts");
  const page = await entry(n, "pages");
  const locked = await entry(n, "locked");
  await seedState(n, partOf("locked", locked, null), "archive", {
    definitionHash: HASH,
  });
  await seedState(n, partOf("posts", post, null), "archive", {
    definitionHash: HASH,
  });
  await seedState(n, partOf("pages", page, null), "archive", {
    definitionHash: HASH,
  });
  const place = newPlace("workflow:move-stranded");
  folders.push(place.projectFolder);
  const admin = await resolveActingPerson(adapterOf(n), place);
  await writeOwnerChoice(
    place.ownersFolder,
    await ownerKey(place.projectFolder, place.database),
    { userId: "ed", email: "ed@example.test" }
  );
  const editor = await resolveActingPerson(adapterOf(n), place);
  if (admin.kind !== "person" || editor.kind !== "person") {
    throw new Error("the install has no person to act as");
  }
  return { post, page, locked, admin, editor };
}

/** A command's run over the harness, scoped as `scope` says, with the configuration's rules. */
const runOf = (n: TestNextly, scope: { collection?: string } = {}) => ({
  adapter: adapterOf(n),
  workflows: registeredWorkflows(),
  rules: entityRulesOf({ collections: COLLECTIONS }),
  ...scope,
});

/** The refusal's code and words, or "allowed". */
async function refusalOf(
  n: TestNextly,
  person: ResolvedPerson,
  scope: { collection?: string } = {}
): Promise<string> {
  try {
    await refuseMoveUnlessPermitted(runOf(n, scope), person);
    return "allowed";
  } catch (error) {
    const { code, what } = error as { code: string; what: string };
    return `${code}: ${what}`;
  }
}

describe.each(getConfiguredTestDialects())(
  "the command line acting as an editor (%s)",
  dialect => {
    it("lists only what the editor may read, where the administrator sees everything", async () => {
      const n = await boot(dialect);
      const { post, page, locked, admin, editor } = await install(n, false);
      expect(editor).toMatchObject({ email: "ed@example.test", chosen: true });

      const seen = async (person: ResolvedPerson) =>
        (await strandedSeenBy(runOf(n), person))
          .map(state => `${state.scopeSlug} ${state.entryId}`)
          .sort();
      expect(await seen(admin)).toEqual(
        [`locked ${locked}`, `pages ${page}`, `posts ${post}`].sort()
      );
      expect(await seen(editor)).toEqual([`posts ${post}`]);
    });

    it("refuses a move the editor may not make, naming the permission, and moves nothing", async () => {
      const n = await boot(dialect);
      const { post, admin, editor } = await install(n, false);

      expect(await refusalOf(n, editor, { collection: "posts" })).toBe(
        "ACTING_PERSON_NOT_PERMITTED: Ed may not run `nextly workflow:move-stranded` here: it needs `update-posts`. Nothing was changed."
      );
      // Unscoped, every collection the workflows reach is named.
      const unscoped = await refusalOf(n, editor);
      expect(unscoped).toContain("`update-posts`");
      expect(unscoped).toContain("`update-pages`");
      // The collection's own rule refuses the editor, though they hold `update-locked`.
      expect(await refusalOf(n, editor, { collection: "locked" })).toBe(
        "ACTING_PERSON_NOT_PERMITTED: Ed may not run `nextly workflow:move-stranded` here: it needs `update-locked`. Nothing was changed."
      );
      expect(await refusalOf(n, admin)).toBe("allowed");
      expect(await stateOf(n, partOf("posts", post, null))).toMatchObject({
        stage: "archive",
      });
    });

    it("records a move the editor may make as the editor, and refuses --as naming anyone else", async () => {
      const n = await boot(dialect);
      const { post, editor } = await install(n, true);

      expect(() => moverOf("ada@example.test", editor)).toThrow(
        expect.objectContaining({ code: "MOVER_NOT_LOCAL_OWNER" })
      );
      expect(moverOf("ED@example.test", editor)).toBe("ed@example.test");
      expect(moverOf(undefined, editor)).toBe("ed@example.test");
      expect(moverOf("ann@example.test", undefined)).toBe("ann@example.test");

      expect(await refusalOf(n, editor, { collection: "posts" })).toBe(
        "allowed"
      );
      await moveStrandedReviewStates(adapterOf(n), {
        workflows: registeredWorkflows(),
        collection: "posts",
        to: "draft",
        as: moverOf(undefined, editor) ?? "",
        comment: "the archive stage was retired",
      });
      const moves = (await workflowEvents(n, "posts", post)).filter(
        event => event.kind === "workflow-stranded-moved"
      );
      expect(moves).toEqual([
        expect.objectContaining({ actorKind: "person", actorId: "ed" }),
      ]);
    });

    it("moves the stranded documents after checking an unscoped move, the workflows read twice", async () => {
      const n = await boot(dialect);
      const { post, page, locked, admin } = await install(n, false);
      // The workflows as the command has them: the registry's own iterator, read once by the
      // check and again by the move.
      const registry = new Map(
        registeredWorkflows().map(each => [each.workflow.slug, each])
      );
      const run = strandedRunOn(
        adapterOf(n),
        registry.values(),
        { collections: COLLECTIONS },
        {}
      );

      await refuseMoveUnlessPermitted(run, admin);
      const moved = await moveStrandedReviewStates(run.adapter, {
        workflows: run.workflows,
        to: "draft",
        as: admin.email,
        comment: "the archive stage was retired",
      });
      expect(moved.map(each => each.document.entryId).sort()).toEqual(
        [post, page, locked].sort()
      );
    });
  }
);
