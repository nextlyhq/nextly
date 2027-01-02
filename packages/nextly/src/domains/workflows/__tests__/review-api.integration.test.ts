/**
 * Developers read and move review state through REST and the Direct API, with the admin's rules,
 * on every configured dialect. Each case runs through both doors against the same assertions.
 *
 * - A document's review state is read part by part, each where it stands, with the revision and
 *   version a step says it saw.
 * - Every operation needs the right to read the document: a caller who holds a step but may not
 *   read the collection is answered as though the document did not exist, and nothing waits for
 *   them there.
 * - A step keeps its own rules through both doors: an API key's approval is refused, and a step on
 *   a part that moved since the caller saw it is refused.
 * - A move over several documents moves each it may and names each refusal with its reason; an
 *   approval over several is refused before anything moves.
 * - What waits for a caller is what is assigned to them in a stage whose step they may take, a page
 *   at a time, counted.
 * - Each part names who it waits for: its assignee, else its stage's default reviewer where they may
 *   take the stage's primary step, else the roles that may; no one in a stage with no step out.
 * - Each part names its last move: the latest workflow event that involved it, not the document's
 *   latest and not its first.
 * - Each part's stage, and each waiting item's, is named as Settings shows it: the label and
 *   colour saved for it, else the code's label and no colour.
 * - Each step out of a part's stage says whether the caller may take it, judged as the step itself
 *   judges its caller (its permission, a person for an approval, no self-approval where refused),
 *   and whether it is the stage's primary step.
 * - A document of a collection with no workflow reads as no workflow and no parts; a missing
 *   document, or one the caller may not read, is not found either way.
 *
 * The plausible broken surfaces: one that checks only the step's permission (and so shows review
 * state the caller may not read), one that moves every document of a bulk request or none, one
 * that lets a bulk approval through, one that tells every caller they may take every step, one that
 * answers "no workflow" before asking whether the caller may read the document, and a REST route
 * and a Direct API call that disagree.
 */

// Set before the harness boots (env validation reads it once), so a session can be signed.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { sql, type SQL } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiKeyScope } from "../../../auth/authenticated-scope";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { statementsOf } from "../../../database/__tests__/integration/helpers/count-statements";
import { container } from "../../../di/container";
import { permissionSlug } from "../../../schemas/_zod/rbac";
import {
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { defineCollection, text } from "../../../config";
import { getSchema } from "../../../api/singles-detail";
import { createDynamicHandlers } from "../../../routeHandler";
import { ServiceContainer } from "../../../services/index";
import { listRoleSlugsForUserOrRefuse } from "../../../services/lib/permissions";
import type { ApiKeyService } from "../../auth/services/api-key-service";
import { systemColumnDriverValue } from "../../schema/services/runtime-schema-generator";
import { storedSchemaSeq } from "../../schema/stored-schema-seq";
import { defineWorkflow } from "../define-workflow";
import { workflowDefinitionHash } from "../hash";
import { REVIEW_API_ERROR_CODES } from "../review-api";
import { writeWorkflowSettings } from "../workflow-settings-repository";

import {
  bootSteps,
  entry,
  partOf,
  giveRole,
  person,
  role,
  saveIn,
  seedState,
  seedStates,
  shownVersion,
  stateDb,
  stateOf,
  superAdminRole,
  versionOf,
  type Grant,
} from "./helpers/step-harness";
import { editorial } from "./helpers/step-workflows";

/**
 * The action each editorial step needs, as Settings names it: the one it names, else `publish`
 * into a stage that allows publishing (`fastTrack` into Cleared), else `update`.
 */
const EDITORIAL_ACTIONS: Record<string, string> = {
  send: "update",
  clear: "sign-off",
  bounce: "sign-off",
  park: "update",
  resume: "update",
  fastTrack: "publish",
};

/**
 * The action of each editorial stage's primary step: the one marked primary, or a stage's only
 * step out (Cleared's Send back). Its permission lets a reader assign a part in the stage.
 */
const EDITORIAL_PRIMARY: Record<string, string> = {
  writing: "update",
  legal: "sign-off",
  hold: "update",
  cleared: "sign-off",
};

const HASH = workflowDefinitionHash(editorial);
const PAGES = "pages";
const POSTS = "posts";

/** Draft → Done, and no step out of Done: a part there waits for no one. */
const straight = defineWorkflow({
  slug: "straight",
  label: "Straight",
  stages: [
    { name: "draft", label: "Draft" },
    { name: "done", label: "Done", allowsPublish: true },
  ],
  steps: [
    {
      name: "finish",
      label: "Finish",
      kind: "approve",
      from: "draft",
      to: "done",
    },
  ],
});
const BRIEFS = "briefs";
const briefs = defineCollection({
  slug: BRIEFS,
  status: true,
  versions: { drafts: true },
  workflow: straight,
  fields: [text({ name: "title" })],
});

/**
 * Localized, starting in a review stage (`straight`'s Draft), read in every language but Spanish:
 * its unmoved parts wait for an approver, a language its reader may not read never among them.
 */
const MINUTES = "minutes";
const minutes = defineCollection({
  slug: MINUTES,
  status: true,
  localized: true,
  versions: { drafts: true },
  workflow: straight,
  access: { read: ({ locale }) => locale !== "es" },
  fields: [
    text({ name: "title", localized: true }),
    // Shared by every language, so the document has a shared part.
    text({ name: "code", localized: false }),
  ],
});

/** Sets when the documents `ids` of `slug` were created: one moment, so their order ties on it. */
async function createdAtOf(
  t: TestNextly,
  slug: string,
  ids: readonly string[],
  at: Date
): Promise<void> {
  const registry = container.get<{
    getCollectionBySlug(slug: string): Promise<{ tableName: string } | null>;
  }>("collectionRegistryService");
  const table = (await registry.getCollectionBySlug(slug))?.tableName;
  if (table === undefined) throw new Error(`no table for ${slug}`);
  const dialect = t.adapter.dialect as SupportedDialect;
  // A statement that returns no rows: SQLite's driver runs one, the others execute it.
  const db = t.adapter.getDrizzle<{
    run(statement: SQL): unknown;
    execute(statement: SQL): Promise<unknown>;
  }>();
  const run = (statement: SQL) =>
    dialect === "sqlite" ? db.run(statement) : db.execute(statement);
  await run(
    sql`UPDATE ${sql.identifier(table)} SET ${sql.identifier("created_at")} = ${systemColumnDriverValue(dialect, "created_at", at)} WHERE ${sql.identifier("id")} IN (${sql.join(
      ids.map(id => sql`${id}`),
      sql`, `
    )})`
  );
}

/** Under the editorial workflow, with a read rule that shows its readers the public rows only. */
const CIRCULARS = "circulars";
const circulars = defineCollection({
  slug: CIRCULARS,
  status: true,
  versions: { drafts: true },
  workflow: editorial,
  access: {
    read: () => ({ team: { equals: "public" } }) as unknown as boolean,
  },
  fields: [text({ name: "title" }), text({ name: "team" })],
});

/** No workflow attached. */
const PLAIN = "plain";
const plain = defineCollection({
  slug: PLAIN,
  status: true,
  versions: { drafts: true },
  fields: [text({ name: "title" })],
});

type Doc = Record<string, unknown>;

let current: TestNextly | undefined;

/** Puts back the server's time zone a case changed with `runIn`. */
let restoreTz: (() => void) | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  restoreTz?.();
  restoreTz = undefined;
});

/**
 * Runs the rest of the case as if the server ran in `zone`: Node reads `TZ` again when it is
 * assigned, so every `Date` made afterwards, and every driver decoding one, uses the new zone.
 */
function runIn(zone: string): void {
  const previous = process.env.TZ;
  process.env.TZ = zone;
  restoreTz = () => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  };
}

const app = (): TestNextly => {
  if (!current) throw new Error("not booted");
  return current;
};

/** A refusal as both doors report it: the HTTP status and the error's code. */
interface Refusal {
  status: number;
  code: string;
}

/**
 * Who a call is made for: a person, or an API key a person made, holding `grants` (which its
 * owner holds too, since a REST key here is a full-access one).
 */
type Who =
  | { kind: "person"; id: string }
  | {
      kind: "key";
      owner: string;
      grants: readonly Grant[];
      /** A key scoped to this one role of its owner's, by id; absent, a full-access key. */
      role?: string;
      /** That role's slug, which a scope names it by. */
      roleSlug?: string;
    };

/** One door: each operation, made for `who`, answering or throwing a {@link Refusal}. */
interface Door {
  name: string;
  reviewState(who: Who, document: Doc): Promise<Doc>;
  takeStep(who: Who, input: Doc): Promise<Doc>;
  stepMany(who: Who, input: Doc): Promise<{ moved: string[]; refused: Doc[] }>;
  assignMany(
    who: Who,
    input: Doc
  ): Promise<{ assigned: string[]; refused: Doc[] }>;
  waiting(
    who: Who,
    query: { page?: number; limit: number; before?: string }
  ): Promise<{
    items: Doc[];
    meta: Doc;
  }>;
}

async function headersFor(who: Who): Promise<Record<string, string>> {
  if (who.kind === "person") {
    const token = await signAccessToken(
      buildClaims({
        userId: who.id,
        email: `${who.id}@example.test`,
        name: who.id,
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env.NEXTLY_SECRET!
    );
    return { cookie: `nextly_session=${token}` };
  }
  // A full-access key, which holds what its owner holds: the grants named are the owner's. Or,
  // given a role, a key scoped to that one role, which holds what the role holds.
  const keys = app().getService("apiKeyService") as unknown as ApiKeyService;
  const { key } = await keys.createApiKey(who.owner, {
    name: `key of ${who.owner}`,
    ...(who.role === undefined
      ? { tokenType: "full-access" as const }
      : { tokenType: "role-based" as const, roleId: who.role }),
    expiresIn: "unlimited",
  });
  return { authorization: `Bearer ${key}` };
}

async function rest(
  method: "GET" | "POST",
  path: string[],
  who: Who,
  body?: unknown,
  query = ""
): Promise<Doc> {
  const handlers = createDynamicHandlers();
  const request = new Request(
    `http://localhost/api/${path.join("/")}${query}`,
    {
      method,
      headers: {
        ...(await headersFor(who)),
        origin: "http://localhost",
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }
  );
  const context = { params: Promise.resolve({ params: path }) };
  const response =
    method === "GET"
      ? await handlers.GET(request, context)
      : await handlers.POST(request, context);
  const json = (await response.json()) as Doc;
  if (response.status >= 400) {
    const refusal: Refusal = {
      status: response.status,
      code: String((json.error as Doc | undefined)?.code),
    };
    throw refusal;
  }
  return json;
}

const REST: Door = {
  name: "REST",
  async reviewState(who, document) {
    const query =
      "single" in document
        ? `?single=${String(document.single)}`
        : `?collection=${String(document.collection)}&id=${String(document.id)}`;
    return rest("GET", ["workflows", "review-state"], who, undefined, query);
  },
  async takeStep(who, input) {
    return (await rest("POST", ["workflows", "steps"], who, input)).item as Doc;
  },
  async stepMany(who, input) {
    const answer = await rest(
      "POST",
      ["workflows", "steps", "bulk"],
      who,
      input
    );
    return {
      moved: (answer.items as Doc[]).map(item => String(item.id)),
      refused: answer.errors as Doc[],
    };
  },
  async assignMany(who, input) {
    const answer = await rest(
      "POST",
      ["workflows", "assignments", "bulk"],
      who,
      input
    );
    return {
      assigned: (answer.items as Doc[]).map(item => String(item.id)),
      refused: answer.errors as Doc[],
    };
  },
  async waiting(who, { page, limit, before }) {
    const query = new URLSearchParams({
      ...(page === undefined ? {} : { page: String(page) }),
      limit: String(limit),
      ...(before === undefined ? {} : { before }),
    });
    const answer = await rest(
      "GET",
      ["workflows", "waiting"],
      who,
      undefined,
      `?${query.toString()}`
    );
    return { items: answer.items as Doc[], meta: answer.meta as Doc };
  },
};

/** A Direct API call made for `who`, its refusal reported as REST reports it. */
async function direct<T>(
  call: (args: Doc) => Promise<T>,
  who: Who
): Promise<T> {
  const args: Doc =
    who.kind === "person"
      ? { overrideAccess: false, user: { id: who.id } }
      : {
          overrideAccess: false,
          user: { id: who.owner },
          actor: apiKeyScope(
            who.grants.map(([action, resource]) => ({
              slug: permissionSlug(action, resource),
              action,
              resource,
            })),
            // A scope names its roles by slug, as authentication resolves a key: a key scoped to
            // a role names that role, a full-access key its owner's roles.
            who.role === undefined
              ? await listRoleSlugsForUserOrRefuse(who.owner)
              : [who.roleSlug ?? who.role]
          ),
          apiKeyId: "key-1",
        };
  try {
    return await call(args);
  } catch (error) {
    const failed = error as { statusCode?: number; code?: string };
    if (typeof failed.statusCode !== "number") throw error;
    const refusal: Refusal = {
      status: failed.statusCode,
      code: String(failed.code),
    };
    throw refusal;
  }
}

const DIRECT: Door = {
  name: "Direct API",
  reviewState: (who, document) =>
    direct(
      args =>
        app().nextly.workflows.reviewState({
          ...args,
          document,
        } as never) as unknown as Promise<Doc>,
      who
    ),
  takeStep: (who, input) =>
    direct(
      args =>
        app().nextly.workflows.takeStep({
          ...args,
          ...input,
        } as never) as unknown as Promise<Doc>,
      who
    ),
  stepMany: async (who, input) => {
    const answer = await direct(
      args => app().nextly.workflows.stepMany({ ...args, ...input } as never),
      who
    );
    return {
      moved: answer.moved.map(each => each.document.entryId),
      // The document as the refusal names it: an entry's id, or a Single's slug.
      refused: answer.refused.map(each => ({
        ...(each.document as unknown as Doc),
        code: each.code,
        message: each.message,
      })),
    };
  },
  assignMany: async (who, input) => {
    const answer = await direct(
      args => app().nextly.workflows.assignMany({ ...args, ...input } as never),
      who
    );
    return {
      assigned: answer.assigned.map(each => each.entryId),
      refused: answer.refused.map(each => ({
        ...(each.document as unknown as Doc),
        code: each.code,
        message: each.message,
      })),
    };
  },
  waiting: (who, { page, limit, before }) =>
    direct(
      args =>
        app().nextly.workflows.waiting({
          ...args,
          ...(page === undefined ? {} : { page }),
          limit,
          ...(before === undefined ? {} : { before }),
        } as never) as unknown as Promise<{ items: Doc[]; meta: Doc }>,
      who
    ),
};

/** What a call refuses with, or a failure when it answers. */
async function refusalOf(call: () => Promise<unknown>): Promise<Refusal> {
  try {
    await call();
  } catch (error) {
    const refusal = error as Partial<Refusal>;
    if (typeof refusal.status === "number") return refusal as Refusal;
    throw error;
  }
  throw new Error("expected a refusal, and the call answered");
}

/** The step input a caller who just read the Page's shared part sends. */
async function seenPage(id: string, step: string, revision = 0): Promise<Doc> {
  return {
    document: { collection: PAGES, id },
    step,
    parts: [null],
    seen: [
      {
        part: null,
        revision,
        version: await versionOf(app(), PAGES, id, null),
      },
    ],
  };
}

const ALICE: Who = { kind: "person", id: "alice" };
const BOB: Who = { kind: "person", id: "bob" };

/** The parts of a document's review state, as either door answers them. */
const partsOf = (state: Doc): Doc[] => state.parts as Doc[];

/** The one part of a document that has only the shared part, as `who` reads it. */
async function onlyPart(
  door: Door,
  id: string,
  who: Who = ALICE
): Promise<Doc> {
  const parts = partsOf(await door.reviewState(who, { collection: PAGES, id }));
  expect(parts).toHaveLength(1);
  return parts[0];
}

/** A role as a part waiting for it names it: its id and name, read from the roles. */
async function roleNamed(id: string): Promise<Doc> {
  const roles = new ServiceContainer(app().adapter).roles;
  return { id, name: (await roles.getRoleById(id)).name };
}

/** A part's steps out of its stage, by name. */
const stepsByName = (part: Doc): Record<string, Doc> =>
  Object.fromEntries(
    (part.steps as Doc[]).map(step => [String(step.name), step])
  );

const byId = (roles: Doc[]) =>
  [...roles].sort((a, b) => String(a.id).localeCompare(String(b.id)));

/** Sets the editorial workflow's default reviewer of `stage`. */
async function defaultReviewer(stage: string, id: string): Promise<void> {
  await writeWorkflowSettings(
    stateDb(app()),
    "editorial",
    { defaultReviewers: { [stage]: { kind: "user", id } } },
    null,
    null
  );
}

const BANNER = "banner";

/**
 * Takes `step` on a document's shared part as `who`, seeing it as `who` just read it through
 * `door`: the revision and version a caller who just read it sends.
 */
async function stepOn(
  door: Door,
  who: Who,
  document: Doc,
  step: string,
  comment?: string
): Promise<void> {
  const shared = partsOf(await door.reviewState(who, document)).find(
    part => part.part === null
  );
  await door.takeStep(who, {
    document,
    step,
    parts: [null],
    seen: [
      {
        part: null,
        revision: Number(shared?.revision ?? 0),
        version: String(shared?.version),
      },
    ],
    ...(comment === undefined ? {} : { comment }),
  });
}

/** The Banner's document, written by trusted code so it exists: its id. */
async function bannerId(): Promise<string> {
  await app().nextly.updateSingle({
    slug: BANNER as never,
    data: { title: "Hello", _overwrite: true },
  } as never);
  const doc = (await app().nextly.findSingle({
    slug: BANNER as never,
    status: "all",
  } as never)) as Doc;
  return String(doc.id);
}

/** Ada writes and sends Pages and the Banner on; Rex clears and bounces them. */
async function writerAndReviewer(): Promise<{ ada: Who; rex: Who }> {
  await person(app(), "ada", [
    ["read", PAGES],
    ["update", PAGES],
    ["read", BANNER],
    ["update", BANNER],
  ]);
  await person(app(), "rex", [
    ["read", PAGES],
    ["sign-off", PAGES],
    ["read", BANNER],
    ["sign-off", BANNER],
  ]);
  return {
    ada: { kind: "person", id: "ada" },
    rex: { kind: "person", id: "rex" },
  };
}

/** Alice may read and edit Pages; Bob holds the sign-off step on Pages and may not read them. */
async function people() {
  await person(app(), "alice", [
    ["read", PAGES],
    ["update", PAGES],
  ]);
  await person(app(), "bob", [["sign-off", PAGES]]);
}

describe.each(getConfiguredTestDialects())(
  "review state through the APIs (%s)",
  dialect => {
    describe.each([REST, DIRECT])("through $name", door => {
      it("answers somebody who only reads a document as for one in no workflow, whatever stage it stands in", async () => {
        current = await bootSteps(dialect);
        await people();
        await person(app(), "ori", [["read", PAGES]]);
        const ORI: Who = { kind: "person", id: "ori" };
        const waiting = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, waiting, null), "legal", {
          definitionHash: HASH,
        });
        const fresh = await entry(app(), PAGES);

        for (const id of [waiting, fresh]) {
          expect(
            await door.reviewState(ORI, { collection: PAGES, id })
          ).toMatchObject({ workflow: null, parts: [] });
        }
        // The control: whoever edits Pages is told where the same document stands.
        expect(
          partsOf(
            await door.reviewState(ALICE, { collection: PAGES, id: waiting })
          )
        ).toEqual([expect.objectContaining({ stage: "legal" })]);
      });

      it("reads a document's review state, where each part stands", async () => {
        current = await bootSteps(dialect);
        await people();
        const id = await entry(app(), PAGES);

        const state = await door.reviewState(ALICE, { collection: PAGES, id });

        expect(state.workflow).toEqual({
          slug: "editorial",
          label: "Editorial",
        });
        expect(state.parts).toEqual([
          expect.objectContaining({
            part: null,
            stage: "writing",
            publishable: false,
            revision: 0,
            version: await versionOf(app(), PAGES, id, null),
            steps: [expect.objectContaining({ name: "send", kind: "submit" })],
          }),
        ]);
      });

      it("tells the caller which steps out of a part's stage they may take, by each step's permission", async () => {
        current = await bootSteps(dialect);
        await people();
        const RITA: Who = { kind: "person", id: "rita" };
        await person(app(), "rita", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
        });

        const forRita = stepsByName(await onlyPart(door, id, RITA));
        const forAlice = stepsByName(await onlyPart(door, id, ALICE));

        // Clear names sign-off: Rita holds it, Alice does not.
        expect(forRita.clear.mayTake).toBe(true);
        expect(forAlice.clear.mayTake).toBe(false);
        // Park names none, so it needs the right to edit: Alice holds it, Rita does not.
        expect(forAlice.park.mayTake).toBe(true);
        expect(forRita.park.mayTake).toBe(false);
      });

      it("tells a writer they may send a draft on, and one who may not edit that they may not", async () => {
        current = await bootSteps(dialect);
        await people();
        const RITA: Who = { kind: "person", id: "rita" };
        await person(app(), "rita", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        const id = await entry(app(), PAGES);

        expect(stepsByName(await onlyPart(door, id, ALICE)).send).toMatchObject(
          { kind: "submit", mayTake: true }
        );
        expect(stepsByName(await onlyPart(door, id, RITA)).send).toMatchObject({
          kind: "submit",
          mayTake: false,
        });
      });

      it("tells an API key it may take no approval, whatever it holds", async () => {
        current = await bootSteps(dialect);
        await people();
        const KIM: Who = { kind: "person", id: "kim" };
        await person(app(), "kim", [
          ["read", PAGES],
          ["update", PAGES],
          ["sign-off", PAGES],
        ]);
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
        });
        const key: Who = {
          kind: "key",
          owner: "kim",
          grants: [
            ["read", PAGES],
            ["update", PAGES],
            ["sign-off", PAGES],
          ],
        };

        const forKey = stepsByName(await onlyPart(door, id, key));
        const forKim = stepsByName(await onlyPart(door, id, KIM));

        expect(forKey.clear.mayTake).toBe(false);
        expect(forKey.bounce.mayTake).toBe(false);
        // A move it holds the permission for, it may take.
        expect(forKey.park.mayTake).toBe(true);
        // Its owner, a person holding the same, may approve.
        expect(forKim.clear.mayTake).toBe(true);
      });

      it("tells the person who brought a part into its stage they may not take a step that refuses it", async () => {
        current = await bootSteps(dialect);
        await people();
        const RITA: Who = { kind: "person", id: "rita" };
        await person(app(), "rita", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
          enteredBy: "rita",
        });

        const steps = stepsByName(await onlyPart(door, id, RITA));

        // Clear refuses self-approval; Bounce, which needs the same permission, does not.
        expect(steps.clear.mayTake).toBe(false);
        expect(steps.bounce.mayTake).toBe(true);
      });

      it("tells the caller whether they may publish it without review, as the publish gate judges it", async () => {
        current = await bootSteps(dialect);
        await people();
        await person(app(), "una", [
          ["read", PAGES],
          ["publish-without-review", PAGES],
        ]);
        await person(app(), "nan", [["read", PAGES]]);
        const id = await entry(app(), PAGES);
        const document = { collection: PAGES, id };
        // A key holding the permission itself: an emergency publish is a person's act.
        const key: Who = {
          kind: "key",
          owner: "una",
          grants: [
            ["read", PAGES],
            ["publish-without-review", PAGES],
          ],
        };

        const holder = await door.reviewState(
          { kind: "person", id: "una" },
          document
        );
        const other = await door.reviewState(
          { kind: "person", id: "nan" },
          document
        );
        const byKey = await door.reviewState(key, document);

        expect(holder.mayPublishWithoutReview).toBe(true);
        expect(other.mayPublishWithoutReview).toBe(false);
        expect(byKey.mayPublishWithoutReview).toBe(false);
      });

      it("marks the stage's primary step, and only it", async () => {
        current = await bootSteps(dialect);
        await people();
        const inLegal = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, inLegal, null), "legal", {
          definitionHash: HASH,
        });
        const inWriting = await entry(app(), PAGES);

        const legal = (await onlyPart(door, inLegal)).steps as Doc[];
        const writing = (await onlyPart(door, inWriting)).steps as Doc[];

        // Three steps out of Legal check, Clear marked primary.
        expect(legal.map(step => [step.name, step.primary])).toEqual([
          ["clear", true],
          ["bounce", false],
          ["park", false],
        ]);
        // A stage's only step out is its primary one.
        expect(writing.map(step => [step.name, step.primary])).toEqual([
          ["send", true],
        ]);
      });

      it("marks the steps that need a comment: a request for changes always, any other that asks", async () => {
        current = await bootSteps(dialect);
        await people();
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
        });

        const steps = (await onlyPart(door, id)).steps as Doc[];

        expect(steps.map(step => [step.name, step.commentRequired])).toEqual([
          ["clear", false],
          ["bounce", true],
          ["park", true],
        ]);
      });

      it.runIf(door.name === "REST")(
        "names a collection's workflow in its schema read, before any document exists, and null where none is attached",
        async () => {
          current = await bootSteps(dialect, undefined, {
            collections: [plain],
          });
          await people();
          await person(app(), "carol", [
            ["read", PLAIN],
            ["update", PLAIN],
          ]);

          const held = await rest(
            "GET",
            ["collections", "schema", PAGES],
            ALICE
          );
          const free = await rest("GET", ["collections", "schema", PLAIN], {
            kind: "person",
            id: "carol",
          });

          // Its stages by name and label, which a list filters by, each with its primary step's
          // action, whose permission lets a reader assign there; and its steps by name, label,
          // kind and whether each needs a comment: a list takes the workflow's one step of a kind
          // in bulk (Submit for review, Send back), asking first for a comment one needs, and
          // never an approval.
          expect(held.workflow).toEqual({
            slug: "editorial",
            label: "Editorial",
            stages: editorial.stages.map(stage => ({
              name: stage.name,
              label: stage.label,
              primaryAction: EDITORIAL_PRIMARY[stage.name],
            })),
            steps: editorial.steps.map(step => ({
              name: step.name,
              label: step.label,
              kind: step.kind,
              commentRequired: step.commentRequired,
              action: EDITORIAL_ACTIONS[step.name],
            })),
          });
          expect(free.workflow).toBeNull();

          // A stage's label saved in Settings is the label the schema read names it by, as
          // every other surface shows it, so a list's stage filter agrees with its Review column.
          await writeWorkflowSettings(
            stateDb(app()),
            "editorial",
            { stages: { legal: { label: "Lawyers" } } },
            null,
            null
          );
          const relabelled = await rest(
            "GET",
            ["collections", "schema", PAGES],
            ALICE
          );
          expect(
            (relabelled.workflow as { stages: Doc[] }).stages.find(
              stage => stage.name === "legal"
            )
          ).toEqual({
            name: "legal",
            label: "Lawyers",
            primaryAction: "sign-off",
          });

          // A visitor is refused the read, so the workflow is never named to one.
          const anonymous = await createDynamicHandlers().GET(
            new Request(`http://localhost/api/collections/schema/${PAGES}`, {
              headers: { origin: "http://localhost" },
            }),
            {
              params: Promise.resolve({
                params: ["collections", "schema", PAGES],
              }),
            }
          );
          expect(anonymous.status).toBe(401);
          expect(await anonymous.text()).not.toContain("editorial");
        }
      );

      it.runIf(door.name === "REST")(
        "names a Single's workflow in its schema read, and never to a visitor",
        async () => {
          current = await bootSteps(dialect);
          await person(app(), "dana", [["read", "banner"]]);

          const read = await rest("GET", ["singles", "banner", "schema"], {
            kind: "person",
            id: "dana",
          });

          // The same summary a collection's schema read names: stages and steps included.
          expect(read.workflow).toEqual({
            slug: "editorial",
            label: "Editorial",
            stages: editorial.stages.map(stage => ({
              name: stage.name,
              label: stage.label,
              primaryAction: EDITORIAL_PRIMARY[stage.name],
            })),
            steps: editorial.steps.map(step => ({
              name: step.name,
              label: step.label,
              kind: step.kind,
              commentRequired: step.commentRequired,
              action: EDITORIAL_ACTIONS[step.name],
            })),
          });
          // The exported schema helper a site can mount names it the same way.
          const mounted = await getSchema(
            new Request("http://localhost/api/singles/banner/schema", {
              headers: {
                ...(await headersFor({ kind: "person", id: "dana" })),
                origin: "http://localhost",
              },
            }),
            "banner"
          );
          expect(mounted.status).toBe(200);
          expect(((await mounted.json()) as Doc).workflow).toEqual({
            slug: "editorial",
            label: "Editorial",
            stages: editorial.stages.map(stage => ({
              name: stage.name,
              label: stage.label,
              primaryAction: EDITORIAL_PRIMARY[stage.name],
            })),
            steps: editorial.steps.map(step => ({
              name: step.name,
              label: step.label,
              kind: step.kind,
              commentRequired: step.commentRequired,
              action: EDITORIAL_ACTIONS[step.name],
            })),
          });

          // A visitor is refused the read, so the workflow is never named to one.
          const anonymous = await createDynamicHandlers().GET(
            new Request("http://localhost/api/singles/banner/schema", {
              headers: { origin: "http://localhost" },
            }),
            {
              params: Promise.resolve({
                params: ["singles", "banner", "schema"],
              }),
            }
          );
          expect(anonymous.status).toBe(401);
          expect(await anonymous.text()).not.toContain("editorial");
        }
      );

      it("answers a document of a collection with no workflow as no workflow and no parts", async () => {
        current = await bootSteps(dialect, undefined, {
          collections: [plain],
        });
        await person(app(), "alice", [
          ["read", PLAIN],
          ["update", PLAIN],
        ]);
        const id = await entry(app(), PLAIN);

        const state = await door.reviewState(ALICE, { collection: PLAIN, id });
        // A step on it is still refused, as having no workflow.
        const step = await refusalOf(() =>
          door.takeStep(ALICE, {
            document: { collection: PLAIN, id },
            step: "send",
            parts: [null],
            seen: [],
          })
        );

        expect(state).toEqual({
          workflow: null,
          parts: [],
          mayPublishWithoutReview: false,
        });
        expect(step).toEqual({ status: 400, code: "VALIDATION_ERROR" });
      });

      it("answers a missing document, or one the caller may not read, as not found, with a workflow or none", async () => {
        current = await bootSteps(dialect, undefined, {
          collections: [plain],
        });
        await person(app(), "alice", [
          ["read", PLAIN],
          ["read", PAGES],
        ]);
        // Bob holds a step on Pages and nothing at all of the plain collection.
        await person(app(), "bob", [["sign-off", PAGES]]);
        const id = await entry(app(), PLAIN);
        const missing = "00000000-0000-4000-8000-000000000000";

        const missingPlain = await refusalOf(() =>
          door.reviewState(ALICE, { collection: PLAIN, id: missing })
        );
        const missingPage = await refusalOf(() =>
          door.reviewState(ALICE, { collection: PAGES, id: missing })
        );
        const unreadable = await refusalOf(() =>
          door.reviewState(BOB, { collection: PLAIN, id })
        );

        expect(missingPlain).toEqual({ status: 404, code: "NOT_FOUND" });
        expect(missingPage).toEqual({ status: 404, code: "NOT_FOUND" });
        expect(unreadable).toEqual({ status: 404, code: "NOT_FOUND" });
      });

      describe("a move touching a language its caller may not read the document in", () => {
        const LENA: Who = { kind: "person", id: "lena" };

        /** A Letter whose English, Spanish and shared parts are in Legal check; Lena may not read Spanish. */
        async function letterInLegal(): Promise<string> {
          current = await bootSteps(dialect);
          // Letters are read in every language but Spanish.
          await person(app(), "lena", [
            ["read", "letters"],
            ["update", "letters"],
            ["sign-off", "letters"],
          ]);
          const id = await entry(app(), "letters");
          for (const part of ["en", "es", null]) {
            await seedState(app(), partOf("letters", id, part), "legal", {
              definitionHash: HASH,
            });
          }
          return id;
        }

        /** Parking `parts` of the Letter, as a caller who read each of `seen` sends it. */
        async function parking(
          id: string,
          parts: "all" | (string | null)[],
          seen: (string | null)[]
        ): Promise<Doc> {
          return {
            document: { collection: "letters", id },
            step: "park",
            parts,
            comment: "Waiting on the client",
            seen: await Promise.all(
              seen.map(async part => ({
                part,
                revision: 1,
                version: await versionOf(app(), "letters", id, part),
              }))
            ),
          };
        }

        const stageOf = async (id: string, part: string | null) =>
          (await stateOf(app(), partOf("letters", id, part)))?.stage;

        it("refuses a step on every part, and moves none", async () => {
          const id = await letterInLegal();

          const input = await parking(id, "all", ["en", "es", null]);
          const refusal = await refusalOf(() => door.takeStep(LENA, input));

          expect(refusal).toEqual({ status: 404, code: "NOT_FOUND" });
          expect(await stageOf(id, "es")).toBe("legal");
          expect(await stageOf(id, "en")).toBe("legal");
          expect(await stageOf(id, null)).toBe("legal");
        });

        it("refuses a step naming that language among others, and moves none", async () => {
          const id = await letterInLegal();

          const input = await parking(id, ["en", "es"], ["en", "es"]);
          const refusal = await refusalOf(() => door.takeStep(LENA, input));

          expect(refusal).toEqual({ status: 404, code: "NOT_FOUND" });
          expect(await stageOf(id, "es")).toBe("legal");
          expect(await stageOf(id, "en")).toBe("legal");
        });

        it("refuses a step on every part over several documents, naming the document", async () => {
          const id = await letterInLegal();
          const one = await parking(id, "all", ["en", "es", null]);

          const answer = await door.stepMany(LENA, {
            step: one.step,
            comment: one.comment,
            documents: [
              { document: one.document, parts: one.parts, seen: one.seen },
            ],
          });

          expect(answer.moved).toEqual([]);
          expect(answer.refused).toEqual([
            expect.objectContaining({ id, code: "NOT_FOUND" }),
          ]);
          expect(await stageOf(id, "es")).toBe("legal");
          expect(await stageOf(id, "en")).toBe("legal");
        });

        it("refuses an assignment of that language's part over several documents", async () => {
          const id = await letterInLegal();

          const answer = await door.assignMany(LENA, {
            assignments: [
              {
                document: { collection: "letters", id },
                part: "es",
                revision: 1,
                assignee: { kind: "user", id: "lena" },
              },
            ],
          });

          expect(answer.assigned).toEqual([]);
          expect(answer.refused).toEqual([
            expect.objectContaining({ id, code: "NOT_FOUND" }),
          ]);
          expect(
            (await stateOf(app(), partOf("letters", id, "es")))?.assignee ??
              null
          ).toBeNull();
        });

        it("still moves and assigns the languages it may read, which is the control", async () => {
          const id = await letterInLegal();

          await door.takeStep(LENA, await parking(id, ["en"], ["en"]));
          const assigned = await door.assignMany(LENA, {
            assignments: [
              {
                document: { collection: "letters", id },
                part: null,
                revision: 1,
                assignee: { kind: "user", id: "lena" },
              },
            ],
          });

          expect(await stageOf(id, "en")).toBe("hold");
          expect(await stageOf(id, "es")).toBe("legal");
          expect(assigned.assigned).toEqual([id]);
        });
      });

      it("leaves out the parts in a language its reader may not read the document in", async () => {
        current = await bootSteps(dialect);
        // Letters are read in every language but Spanish.
        await person(app(), "lena", [
          ["read", "letters"],
          ["update", "letters"],
          ["sign-off", "letters"],
        ]);
        const LENA: Who = { kind: "person", id: "lena" };
        const id = await entry(app(), "letters");
        await seedState(app(), partOf("letters", id, "es"), "legal", {
          definitionHash: HASH,
          assignee: { kind: "user", id: "lena" },
        });
        await seedState(app(), partOf("letters", id, "en"), "legal", {
          definitionHash: HASH,
          assignee: { kind: "user", id: "lena" },
        });

        const state = await door.reviewState(LENA, {
          collection: "letters",
          id,
        });

        const parts = (state.parts as { part: string | null }[]).map(
          each => each.part
        );
        expect(parts).toContain("en");
        expect(parts).not.toContain("es");
        // Nor is the Spanish part listed among what waits for her, though it is assigned to her.
        const waiting = await door.waiting(LENA, { page: 1, limit: 10 });
        const listed = (waiting.items as { part: string | null }[]).map(
          each => each.part
        );
        expect(listed).toContain("en");
        expect(listed).not.toContain("es");
      });

      it("answers a caller who holds a step but may not read the document as though it did not exist", async () => {
        current = await bootSteps(dialect);
        await people();
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
          assignee: { kind: "user", id: "bob" },
        });

        const read = await refusalOf(() =>
          door.reviewState(BOB, { collection: PAGES, id })
        );
        const step = await refusalOf(async () =>
          door.takeStep(BOB, await seenPage(id, "clear", 1))
        );
        const waiting = await door.waiting(BOB, { page: 1, limit: 10 });

        expect(read).toEqual({ status: 404, code: "NOT_FOUND" });
        expect(step).toEqual({ status: 404, code: "NOT_FOUND" });
        expect(waiting.items).toEqual([]);
        // Nothing moved.
        expect((await stateOf(app(), partOf(PAGES, id, null)))?.stage).toBe(
          "legal"
        );
      });

      it("refuses an API key's approval, whatever the key holds", async () => {
        current = await bootSteps(dialect);
        await people();
        await person(app(), "kim", [
          ["read", PAGES],
          ["update", PAGES],
          ["sign-off", PAGES],
        ]);
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
        });
        const key: Who = {
          kind: "key",
          owner: "kim",
          grants: [
            ["read", PAGES],
            ["update", PAGES],
            ["sign-off", PAGES],
          ],
        };

        const refusal = await refusalOf(async () =>
          door.takeStep(key, await seenPage(id, "clear", 1))
        );

        expect(refusal.status).toBe(403);
        expect((await stateOf(app(), partOf(PAGES, id, null)))?.stage).toBe(
          "legal"
        );
      });

      it("refuses a step on a part that moved since the caller saw it", async () => {
        current = await bootSteps(dialect);
        await people();
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "writing", {
          definitionHash: HASH,
        });

        // Seen at revision 0, as though the part had no review state yet.
        const refusal = await refusalOf(async () =>
          door.takeStep(ALICE, await seenPage(id, "send", 0))
        );

        expect(refusal).toEqual({ status: 409, code: "CONFLICT" });
      });

      it("moves each document it may over several, and names each refusal", async () => {
        current = await bootSteps(dialect);
        await people();
        const first = await entry(app(), PAGES);
        const second = await entry(app(), PAGES);
        const sent = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, sent, null), "legal", {
          definitionHash: HASH,
        });
        const documents = [];
        for (const [id, revision] of [
          [first, 0],
          [second, 0],
          [sent, 1],
        ] as const) {
          const { step: _step, ...seen } = await seenPage(id, "send", revision);
          documents.push(seen);
        }

        const answer = await door.stepMany(ALICE, { step: "send", documents });

        expect(answer.moved.sort()).toEqual([first, second].sort());
        expect(answer.refused).toEqual([
          expect.objectContaining({ id: sent, code: "CONFLICT" }),
        ]);
      });

      it("refuses an approval over several documents before anything moves", async () => {
        current = await bootSteps(dialect);
        await people();
        await person(app(), "rita", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
          enteredBy: "alice",
        });
        const { step: _step, ...seen } = await seenPage(id, "clear", 1);

        const refusal = await refusalOf(() =>
          door.stepMany(
            { kind: "person", id: "rita" },
            {
              step: "clear",
              documents: [seen],
            }
          )
        );

        expect(refusal).toEqual({ status: 400, code: "VALIDATION_ERROR" });
        expect((await stateOf(app(), partOf(PAGES, id, null)))?.stage).toBe(
          "legal"
        );
      });

      it("refuses an approval over a document its caller may not read as not found, never telling its workflow", async () => {
        current = await bootSteps(dialect);
        // Bob holds the sign-off on Pages and may not read them.
        await people();
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
          enteredBy: "alice",
        });
        const { step: _step, ...seen } = await seenPage(id, "clear", 1);

        const answer = await door.stepMany(BOB, {
          step: "clear",
          documents: [seen],
        });

        expect(answer.moved).toEqual([]);
        expect(answer.refused).toEqual([
          expect.objectContaining({ id, code: "NOT_FOUND" }),
        ]);
        expect(JSON.stringify(answer)).not.toContain(
          REVIEW_API_ERROR_CODES.bulkApproval
        );
        expect(JSON.stringify(answer)).not.toContain("editorial");
        expect((await stateOf(app(), partOf(PAGES, id, null)))?.stage).toBe(
          "legal"
        );
      });

      it("lists what waits for the caller, a page at a time", async () => {
        current = await bootSteps(dialect);
        await people();
        const ids = [await entry(app(), PAGES), await entry(app(), PAGES)];
        for (const id of ids) {
          await seedState(app(), partOf(PAGES, id, null), "writing", {
            definitionHash: HASH,
            assignee: { kind: "user", id: "alice" },
          });
        }
        // Assigned to someone else who may take the step: not Alice's. (Work assigned to someone
        // who may not would wait for everyone who may, Alice included.)
        await person(app(), "wes", [
          ["read", PAGES],
          ["update", PAGES],
        ]);
        const other = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, other, null), "writing", {
          definitionHash: HASH,
          assignee: { kind: "user", id: "wes" },
        });

        const first = await door.waiting(ALICE, { page: 1, limit: 1 });
        const second = await door.waiting(ALICE, { page: 2, limit: 1 });

        expect(first.meta).toMatchObject({ total: 2, page: 1, hasNext: true });
        expect(
          [...first.items, ...second.items]
            .map(item => (item.document as Doc).entryId)
            .sort()
        ).toEqual([...ids].sort());
      });

      it("names each part's stage, here and in what waits, as Settings shows it: its label and colour, else the code's label and none", async () => {
        current = await bootSteps(dialect);
        await people();
        await writeWorkflowSettings(
          stateDb(app()),
          "editorial",
          { stages: { writing: { label: "Drafting", colour: "#16a34a" } } },
          null,
          null
        );
        const drafting = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, drafting, null), "writing", {
          definitionHash: HASH,
          assignee: { kind: "user", id: "alice" },
        });
        const legal = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, legal, null), "legal", {
          definitionHash: HASH,
        });

        expect(await onlyPart(door, drafting)).toMatchObject({
          stage: "writing",
          stageLabel: "Drafting",
          stageColour: "#16a34a",
        });
        expect(await onlyPart(door, legal)).toMatchObject({
          stage: "legal",
          stageLabel: "Legal check",
          stageColour: null,
        });
        const waiting = await door.waiting(ALICE, { page: 1, limit: 10 });
        expect(waiting.items).toEqual([
          expect.objectContaining({
            stage: "writing",
            stageLabel: "Drafting",
            stageColour: "#16a34a",
          }),
        ]);
      });

      it("names a part's assignee as who it waits for, before its stage's default reviewer", async () => {
        current = await bootSteps(dialect);
        await people();
        await person(app(), "rita", [["sign-off", PAGES]]);
        await defaultReviewer("legal", "rita");
        const desk = await role(app(), "legal-desk", [["sign-off", PAGES]]);
        const toBob = await entry(app(), PAGES);
        const toDesk = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, toBob, null), "legal", {
          definitionHash: HASH,
          assignee: { kind: "user", id: "bob" },
        });
        await seedState(app(), partOf(PAGES, toDesk, null), "legal", {
          definitionHash: HASH,
          assignee: { kind: "role", id: desk },
        });

        expect((await onlyPart(door, toBob)).waitingFor).toEqual({
          kind: "user",
          id: "bob",
          name: "bob",
        });
        expect((await onlyPart(door, toDesk)).waitingFor).toEqual({
          kind: "roles",
          roles: [{ id: desk, name: "legal-desk" }],
        });
      });

      it("names an unassigned part's stage's default reviewer as who it waits for", async () => {
        current = await bootSteps(dialect);
        await people();
        await person(app(), "rita", [["sign-off", PAGES]]);
        await defaultReviewer("legal", "rita");
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
        });

        expect((await onlyPart(door, id)).waitingFor).toEqual({
          kind: "user",
          id: "rita",
          name: "rita",
        });
      });

      it("names the roles holding the stage's primary step where no one is assigned or set", async () => {
        current = await bootSteps(dialect);
        await people();
        const superAdmin = await superAdminRole(app());
        const desk = await role(app(), "legal-desk", [["sign-off", PAGES]]);
        // Holds sign-off only through the role it inherits; a role with one child names a
        // permission of its own.
        const chief = await role(app(), "chief", [["read", PAGES]], [desk]);
        // Holds a step out of Legal check, but not its primary one.
        await role(app(), "parker", [["update", PAGES]]);
        const holdsBob = (
          await new ServiceContainer(app().adapter).roles.findRoleIdBySlug(
            "holds-bob"
          )
        )?.id;
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
        });

        const waiting = (await onlyPart(door, id)).waitingFor as Doc;

        expect(waiting.kind).toBe("roles");
        expect(byId(waiting.roles as Doc[])).toEqual(
          byId([
            await roleNamed(desk),
            await roleNamed(chief),
            await roleNamed(String(holdsBob)),
            await roleNamed(superAdmin),
          ])
        );
      });

      it("passes over a default reviewer who may not take the stage's primary step", async () => {
        current = await bootSteps(dialect);
        await people();
        await person(app(), "dora", [["sign-off", PAGES]], { active: false });
        await defaultReviewer("legal", "dora");
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
        });

        const waiting = (await onlyPart(door, id)).waitingFor as Doc;

        expect(waiting.kind).toBe("roles");
        expect(waiting.roles).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: "holds-bob" }),
          ])
        );
      });

      it("names the holders of the step when the assignee no longer holds it", async () => {
        // Work assigned to someone who has since lost the step waits for everyone who may take it,
        // never for the assignee alone: they can no longer move it.
        current = await bootSteps(dialect);
        await people();
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
          assignee: { kind: "user", id: "alice" },
        });

        const waiting = (await onlyPart(door, id)).waitingFor as Doc;

        expect(waiting.kind).toBe("roles");
        expect(waiting.roles).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: "holds-bob" }),
          ])
        );
      });

      it("lists work whose assignee no longer holds the step for everyone who does", async () => {
        current = await bootSteps(dialect);
        await people();
        // A reviewer who may sign off and read the pages.
        await person(app(), "sam", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        const SAM: Who = { kind: "person", id: "sam" };
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
          assignee: { kind: "user", id: "alice" },
        });

        const forSam = await door.waiting(SAM, { page: 1, limit: 10 });
        expect(
          forSam.items.map(item => (item.document as Doc).entryId)
        ).toEqual([id]);
        expect(forSam.meta).toMatchObject({ total: 1 });
      });

      it("lists unassigned work for every holder, or for the stage's default reviewer alone", async () => {
        current = await bootSteps(dialect);
        await people();
        const open = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, open, null), "legal", {
          definitionHash: HASH,
        });
        const ids = async (who: Who) =>
          (await door.waiting(who, { page: 1, limit: 10 })).items
            .map(item => (item.document as Doc).entryId)
            .sort();
        // No one is set for Legal check: it waits for everyone who may sign off.
        await person(app(), "sam", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        const SAM: Who = { kind: "person", id: "sam" };
        expect(await ids(SAM)).toEqual([open]);

        // Once Rita is its default reviewer, it waits for her alone.
        await person(app(), "rita", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        await defaultReviewer("legal", "rita");
        expect(await ids({ kind: "person", id: "rita" })).toEqual([open]);
        expect(await ids(SAM)).toEqual([]);
      });

      it("lists nothing for an API key in a stage whose next step it may never take", async () => {
        // Legal check's next step is an approval, which a key never takes, whatever it holds: the
        // list shows a caller only work it could move, as the read marks each step it may take.
        current = await bootSteps(dialect);
        await people();
        await person(app(), "kim", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
        });
        const key: Who = {
          kind: "key",
          owner: "kim",
          grants: [
            ["read", PAGES],
            ["sign-off", PAGES],
          ],
        };

        const waiting = await door.waiting(key, { page: 1, limit: 10 });
        expect(waiting.items).toEqual([]);
        expect(waiting.meta).toMatchObject({ total: 0 });
        // Its owner, a person, may approve: the same part waits for them.
        const forKim = await door.waiting(
          { kind: "person", id: "kim" },
          { page: 1, limit: 10 }
        );
        expect(
          forKim.items.map(item => (item.document as Doc).entryId)
        ).toEqual([id]);
      });

      it("counts only the work its caller may read", async () => {
        // A row a read rule hides is neither listed nor counted: a count that took it in would tell
        // the caller it exists.
        current = await bootSteps(dialect, undefined, {
          collections: [circulars],
        });
        await person(app(), "bea", [
          ["read", CIRCULARS],
          ["sign-off", CIRCULARS],
        ]);
        const created = async (team: string) =>
          (
            (await app().nextly.create({
              collection: CIRCULARS,
              data: { title: team, team },
            })) as unknown as { item: { id: string } }
          ).item.id;
        const open = await created("public");
        const hidden = await created("private");
        for (const id of [open, hidden]) {
          await seedState(app(), partOf(CIRCULARS, id, null), "legal", {
            definitionHash: HASH,
          });
        }

        const waiting = await door.waiting(
          { kind: "person", id: "bea" },
          { page: 1, limit: 10 }
        );
        expect(
          waiting.items.map(item => (item.document as Doc).entryId)
        ).toEqual([open]);
        expect(waiting.meta).toMatchObject({ total: 1 });
      });

      it("lists nothing for the person who brought a part into a stage whose step refuses that", async () => {
        // Clear refuses self-approval: the one who brought the part into Legal check may not take
        // it, so it does not wait for them, though it waits for every other holder.
        current = await bootSteps(dialect);
        await people();
        for (const id of ["rita", "sam"]) {
          await person(app(), id, [
            ["read", PAGES],
            ["sign-off", PAGES],
          ]);
        }
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
          enteredBy: "rita",
        });
        const ids = async (who: Who) =>
          (await door.waiting(who, { page: 1, limit: 10 })).items.map(
            item => (item.document as Doc).entryId
          );

        expect(await ids({ kind: "person", id: "rita" })).toEqual([]);
        expect(await ids({ kind: "person", id: "sam" })).toEqual([id]);
      });

      it("pages only the work its caller may read", async () => {
        // A hidden row never takes a page slot: two visible parts and one hidden, two to a page,
        // fill one page, and there is no second.
        current = await bootSteps(dialect, undefined, {
          collections: [circulars],
        });
        await person(app(), "bea", [
          ["read", CIRCULARS],
          ["sign-off", CIRCULARS],
        ]);
        const created = async (team: string) =>
          (
            (await app().nextly.create({
              collection: CIRCULARS,
              data: { title: team, team },
            })) as unknown as { item: { id: string } }
          ).item.id;
        const first = await created("public");
        const hidden = await created("private");
        const second = await created("public");
        for (const id of [first, hidden, second]) {
          await seedState(app(), partOf(CIRCULARS, id, null), "legal", {
            definitionHash: HASH,
          });
        }

        const page = await door.waiting(
          { kind: "person", id: "bea" },
          { page: 1, limit: 2 }
        );
        expect(
          page.items.map(item => (item.document as Doc).entryId).sort()
        ).toEqual([first, second].sort());
        expect(page.meta).toMatchObject({ total: 2, hasNext: false });
      });

      it("lists work its assignee brought into a stage whose step refuses that for every other holder", async () => {
        // Rita holds Clear, but brought this part into Legal check, and Clear refuses self-approval:
        // she cannot move it, so it waits for everyone who may, as though she had lost the step.
        current = await bootSteps(dialect);
        await people();
        for (const id of ["rita", "sam"]) {
          await person(app(), id, [
            ["read", PAGES],
            ["sign-off", PAGES],
          ]);
        }
        const id = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, id, null), "legal", {
          definitionHash: HASH,
          assignee: { kind: "user", id: "rita" },
          enteredBy: "rita",
        });
        const ids = async (who: Who) =>
          (await door.waiting(who, { page: 1, limit: 10 })).items.map(
            item => (item.document as Doc).entryId
          );

        expect(await ids({ kind: "person", id: "sam" })).toEqual([id]);
        expect(await ids({ kind: "person", id: "rita" })).toEqual([]);
        // The read names the same: everyone who may, not Rita.
        const waiting = (await onlyPart(door, id)).waitingFor as Doc;
        expect(waiting.kind).toBe("roles");
      });

      it("pages past work its caller may not move without a short page", async () => {
        // Three parts Sam brought into Legal check come first, and Clear refuses him those. They take
        // no place on a page: the two he may move fill page one, and there is no page two.
        current = await bootSteps(dialect);
        await people();
        await person(app(), "sam", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        const earlier = new Date("2026-11-01T10:00:00.000Z");
        for (let n = 0; n < 3; n += 1) {
          await seedState(
            app(),
            partOf(PAGES, await entry(app(), PAGES), null),
            "legal",
            { definitionHash: HASH, enteredBy: "sam", enteredAt: earlier }
          );
        }
        const movable: string[] = [];
        for (let n = 0; n < 2; n += 1) {
          const id = await entry(app(), PAGES);
          movable.push(id);
          await seedState(app(), partOf(PAGES, id, null), "legal", {
            definitionHash: HASH,
          });
        }

        const page = await door.waiting(
          { kind: "person", id: "sam" },
          { page: 1, limit: 2 }
        );
        expect(
          page.items.map(item => (item.document as Doc).entryId).sort()
        ).toEqual([...movable].sort());
        expect(page.meta).toMatchObject({ total: 2, hasNext: false });
        expect(page.meta.totalCapped).toBeUndefined();
      });

      it("reads review states only a bounded number at a time", async () => {
        // Work assigned to someone who lost the step, to one who brought it in, and to no one: every
        // read of review states the list makes carries a LIMIT, however many rows a stage holds.
        current = await bootSteps(dialect);
        await people();
        await person(app(), "sam", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        await seedState(
          app(),
          partOf(PAGES, await entry(app(), PAGES), null),
          "legal",
          { definitionHash: HASH, assignee: { kind: "user", id: "alice" } }
        );
        await seedState(
          app(),
          partOf(PAGES, await entry(app(), PAGES), null),
          "legal",
          { definitionHash: HASH }
        );
        const SAM: Who = { kind: "person", id: "sam" };

        const reads = (
          await statementsOf(dialect, () =>
            door.waiting(SAM, { page: 1, limit: 10 })
          )
        ).filter(
          statement =>
            /^\s*select/i.test(statement) &&
            statement.includes("nextly_review_states")
        );
        expect(reads.length).toBeGreaterThan(0);
        for (const statement of reads) expect(statement).toMatch(/\blimit\b/i);
      });

      it("asks whether its caller may read the documents in batches, never part by part", async () => {
        // Each part's document is read checked: asked one by one, a long queue is a round trip per
        // part. Asked per collection and language, 15 parts cost what 3 do.
        current = await bootSteps(dialect);
        await people();
        await person(app(), "sam", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        const seed = async (count: number) => {
          for (let n = 0; n < count; n += 1) {
            await seedState(
              app(),
              partOf(PAGES, await entry(app(), PAGES), null),
              "legal",
              { definitionHash: HASH }
            );
          }
        };
        const SAM: Who = { kind: "person", id: "sam" };
        const statements = async () => {
          // The stored schema count is read again once SCHEMA_VERSION_READ_INTERVAL_MS has passed,
          // so a slower call could count that read too. Its clock is frozen and the count read once
          // on it, so neither call below reads it again.
          vi.useFakeTimers({ toFake: ["performance"] });
          try {
            await storedSchemaSeq(app().adapter, { fresh: true });
            // Once to warm what a first call caches, then counted.
            await door.waiting(SAM, { page: 1, limit: 50 });
            return await statementsOf(dialect, () =>
              door.waiting(SAM, { page: 1, limit: 50 })
            );
          } finally {
            vi.useRealTimers();
          }
        };

        await seed(3);
        const few = await statements();
        await seed(12);
        const many = await statements();
        expect(
          (await door.waiting(SAM, { page: 1, limit: 50 })).meta
        ).toMatchObject({ total: 15 });
        // Both lists in the message, so a failure names the statement that differs.
        expect(
          many.length,
          `3 parts:\n${few.join("\n")}\n\n15 parts:\n${many.join("\n")}`
        ).toBe(few.length);
      });

      it("reads exactly as many parts as it may whole, and cuts nothing it read in full", async () => {
        // Exactly 1,000 parts are Sam's own: that read is whole, not cut short, so the work after it
        // in the rest of the stage (an orphan, entered later) is still his, and the total is exact.
        current = await bootSteps(dialect);
        await people();
        await person(app(), "sam", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        // In batched inserts: a thousand statements one by one is slow on a busy database.
        await seedStates(
          app(),
          Array.from({ length: 1000 }, () => partOf(PAGES, randomUUID(), null)),
          "legal",
          { definitionHash: HASH, assignee: { kind: "user", id: "sam" } }
        );
        const orphan = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, orphan, null), "legal", {
          definitionHash: HASH,
          assignee: { kind: "user", id: "alice" },
          enteredAt: new Date("2026-11-03T10:00:00.000Z"),
        });

        const page = await door.waiting(
          { kind: "person", id: "sam" },
          { page: 1, limit: 10 }
        );
        expect(page.items.map(item => (item.document as Doc).entryId)).toEqual([
          orphan,
        ]);
        expect(page.meta).toMatchObject({ total: 1 });
        expect(page.meta.totalCapped).toBeUndefined();
      });

      it("asks whether each assignee may take the step in batches, never one by one", async () => {
        // Every part here is assigned to someone who may not take Clear: people who no longer
        // exist, and people without the step. Each such part waits for every holder, so Sam sees
        // them all. Asked assignee by assignee, 15 distinct assignees cost five times what 3 do;
        // asked in batches, the same.
        current = await bootSteps(dialect);
        await people();
        await person(app(), "sam", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        let made = 0;
        const seed = async (count: number) => {
          for (let n = 0; n < count; n += 1) {
            made += 1;
            // Every third assignee is a real person who reads pages but may not sign off.
            const id = `assignee-${made}`;
            if (made % 3 === 0) await person(app(), id, [["read", PAGES]]);
            await seedState(
              app(),
              partOf(PAGES, await entry(app(), PAGES), null),
              "legal",
              { definitionHash: HASH, assignee: { kind: "user", id } }
            );
          }
        };
        const SAM: Who = { kind: "person", id: "sam" };
        const statements = async () => {
          // The stored schema count is read again once SCHEMA_VERSION_READ_INTERVAL_MS has passed,
          // so a slower call could count that read too. Its clock is frozen and the count read once
          // on it, so neither call below reads it again.
          vi.useFakeTimers({ toFake: ["performance"] });
          try {
            await storedSchemaSeq(app().adapter, { fresh: true });
            // Once to warm what a first call caches, then counted.
            await door.waiting(SAM, { page: 1, limit: 50 });
            return await statementsOf(dialect, () =>
              door.waiting(SAM, { page: 1, limit: 50 })
            );
          } finally {
            vi.useRealTimers();
          }
        };

        await seed(3);
        const few = await statements();
        await seed(12);
        const many = await statements();
        expect(
          (await door.waiting(SAM, { page: 1, limit: 50 })).meta
        ).toMatchObject({ total: 15 });
        // Both lists in the message, so a failure names the statements that differ.
        expect(
          many.length,
          `3 assignees:\n${few.join("\n")}\n\n15 assignees:\n${many.join("\n")}`
        ).toBe(few.length);
        // Fifteen documents and five people made one by one, and four lists read: more than the
        // file's 30 s on a busy MySQL, so the case has a budget of its own.
      }, 90_000);

      it("marks the total a floor when it stops before reading everything", async () => {
        // 6 parts Sam may move come first, then 1,000 no one may read. Page 1 needs 6 (its 5 and one
        // more, to know there is a next), which the first window holds, so it stops there: the
        // total it found is a floor, and there is a next page. Page 2 reads to the end: exact.
        current = await bootSteps(dialect);
        await people();
        await person(app(), "sam", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        const earlier = new Date("2026-11-01T10:00:00.000Z");
        for (let n = 0; n < 6; n += 1) {
          await seedState(
            app(),
            partOf(PAGES, await entry(app(), PAGES), null),
            "legal",
            { definitionHash: HASH, enteredAt: earlier }
          );
        }
        // In batched inserts: a thousand statements one by one is slow on a busy database.
        await seedStates(
          app(),
          Array.from({ length: 1000 }, () => partOf(PAGES, randomUUID(), null)),
          "legal",
          { definitionHash: HASH }
        );
        const SAM: Who = { kind: "person", id: "sam" };

        const first = await door.waiting(SAM, { page: 1, limit: 5 });
        expect(first.items).toHaveLength(5);
        expect(first.meta).toMatchObject({
          total: 6,
          totalCapped: true,
          hasNext: true,
        });
        const second = await door.waiting(SAM, { page: 2, limit: 5 });
        expect(second.items).toHaveLength(1);
        expect(second.meta).toMatchObject({ total: 6, hasNext: false });
        expect(second.meta.totalCapped).toBeUndefined();
      });

      it("walks every page by its cursor, each part once, as parts join the end", async () => {
        // Parts Sam may move, his own work and others', among parts no one may read, three at a time
        // entering their stage in the same minute (so the row's key orders them). Walked 3 at a time
        // by `nextBefore`, with 2 more parts joining the end once the walk has begun, every part
        // comes exactly once, in the list's order, and the last page names no cursor.
        current = await bootSteps(dialect);
        await people();
        await person(app(), "sam", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        const SAM: Who = { kind: "person", id: "sam" };
        const at = (minute: number) =>
          new Date(Date.UTC(2026, 10, 1, 10, minute));
        const waits = async (minute: number, assignee: string) => {
          await seedState(
            app(),
            partOf(PAGES, await entry(app(), PAGES), null),
            "legal",
            {
              definitionHash: HASH,
              enteredAt: at(minute),
              assignee: { kind: "user", id: assignee },
            }
          );
        };
        for (let n = 0; n < 8; n += 1) {
          await waits(Math.floor(n / 3), n % 2 === 0 ? "sam" : "ghost");
          await seedState(app(), partOf(PAGES, randomUUID(), null), "legal", {
            definitionHash: HASH,
            enteredAt: at(Math.floor(n / 3)),
          });
        }
        const idsOf = (page: { items: Doc[] }) =>
          page.items.map(item => String((item.document as Doc).entryId));

        let page = await door.waiting(SAM, { page: 1, limit: 3 });
        const walked = idsOf(page);
        await waits(30, "sam");
        await waits(31, "ghost");
        for (let pages = 1; page.meta.nextBefore !== undefined; pages += 1) {
          expect(pages, "the walk ends").toBeLessThan(10);
          expect(page.meta.hasNext).toBe(true);
          page = await door.waiting(SAM, {
            limit: 3,
            before: String(page.meta.nextBefore),
          });
          walked.push(...idsOf(page));
        }
        expect(page.meta.hasNext).toBe(false);

        const whole = await door.waiting(SAM, { page: 1, limit: 50 });
        expect(whole.meta).toMatchObject({ total: 10 });
        expect(walked).toEqual(idsOf(whole));
      });

      it("refuses a cursor it never gave, and a cursor beside a page number", async () => {
        // The cursor is opaque: text that is not a well-formed position is invalid input, never
        // read as the list's start, and so is a well-formed one naming a time no review state can
        // hold (past the end of 9999, where MySQL's datetime stops); nor is a page number past the
        // first beside one.
        current = await bootSteps(dialect);
        await people();
        await person(app(), "sam", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        const SAM: Who = { kind: "person", id: "sam" };
        await seedState(
          app(),
          partOf(PAGES, await entry(app(), PAGES), null),
          "legal",
          { definitionHash: HASH, assignee: { kind: "user", id: "sam" } }
        );
        await seedState(
          app(),
          partOf(PAGES, await entry(app(), PAGES), null),
          "legal",
          { definitionHash: HASH, assignee: { kind: "user", id: "sam" } }
        );
        const first = await door.waiting(SAM, { page: 1, limit: 1 });
        const cursor = String(first.meta.nextBefore);
        const notGiven = [
          "not a cursor",
          Buffer.from("not json").toString("base64url"),
          Buffer.from(JSON.stringify({ at: "soon", key: "k" })).toString(
            "base64url"
          ),
          // A cursor from before unmoved parts were listed, which names no kind of part.
          Buffer.from(
            JSON.stringify({ at: Date.UTC(2026, 0, 1), key: "a".repeat(64) })
          ).toString("base64url"),
          // Positions at an unmoved part that no list gives: no collection, a part name too long.
          ...[
            { s: "u", at: 0, c: "", id: "x", p: null },
            { s: "u", at: 0, c: "briefs", id: "x", p: "x".repeat(65) },
          ].map(body =>
            Buffer.from(JSON.stringify(body)).toString("base64url")
          ),
          ...[Date.UTC(10000, 0, 1), 8_640_000_000_000_000].map(at =>
            Buffer.from(
              JSON.stringify({ s: "r", at, key: "a".repeat(64) })
            ).toString("base64url")
          ),
        ];
        for (const before of notGiven) {
          expect(
            await refusalOf(() => door.waiting(SAM, { limit: 1, before }))
          ).toEqual({ status: 400, code: "VALIDATION_ERROR" });
        }
        expect(
          await refusalOf(() =>
            door.waiting(SAM, { page: 2, limit: 1, before: cursor })
          )
        ).toEqual({ status: 400, code: "VALIDATION_ERROR" });
      });

      it("marks the total a floor when a registry cannot be listed", async () => {
        // The Singles registry cannot be listed: a read check then knows no kind for a Single's
        // documents and reads them as unreadable. The list shows what it can, but its total is a
        // floor, never an exact count; listed again once it answers, the total is exact.
        current = await bootSteps(dialect);
        await people();
        await person(app(), "sam", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        for (let n = 0; n < 2; n += 1) {
          await seedState(
            app(),
            partOf(PAGES, await entry(app(), PAGES), null),
            "legal",
            { definitionHash: HASH, assignee: { kind: "user", id: "sam" } }
          );
        }
        const SAM: Who = { kind: "person", id: "sam" };
        const singles = container.get<{ getAllSlugs: () => Promise<string[]> }>(
          "singleRegistryService"
        );
        const down = vi
          .spyOn(singles, "getAllSlugs")
          .mockRejectedValue(new Error("the Singles registry is unreachable"));
        try {
          const page = await door.waiting(SAM, { page: 1, limit: 10 });
          expect(page.items).toHaveLength(2);
          expect(page.meta).toMatchObject({ total: 2, totalCapped: true });
        } finally {
          down.mockRestore();
        }
        const again = await door.waiting(SAM, { page: 1, limit: 10 });
        expect(again.meta).toMatchObject({ total: 2 });
        expect(again.meta.totalCapped).toBeUndefined();
      });

      it("reads each stage's waiting work on its own, the caller's ids once a read", async () => {
        // Sam takes the next step out of three stages: Send out of Writing, Clear out of Legal check
        // and Resume out of On hold. Each read of the review states names one stage, so the waiting
        // index serves its order and its limit stops the scan (an OR across stages makes the
        // database sort every match first), and names Sam's people and roles once, not once a stage.
        current = await bootSteps(dialect);
        await people();
        await person(app(), "sam", [
          ["read", PAGES],
          ["update", PAGES],
          ["sign-off", PAGES],
        ]);
        const at = (minute: number) =>
          new Date(Date.UTC(2026, 10, 1, 10, minute));
        const ids: string[] = [];
        const stages = ["writing", "legal", "hold", "legal", "writing", "hold"];
        for (const [minute, stage] of stages.entries()) {
          const id = await entry(app(), PAGES);
          ids.push(id);
          await seedState(app(), partOf(PAGES, id, null), stage, {
            definitionHash: HASH,
            enteredAt: at(minute),
            assignee: { kind: "user", id: "sam" },
          });
        }
        const SAM: Who = { kind: "person", id: "sam" };

        const page = await door.waiting(SAM, { page: 1, limit: 10 });
        expect(
          page.items.map(item => (item.document as Doc).entryId),
          "every part, oldest first, across the three stages"
        ).toEqual(ids);
        const reads = (
          await statementsOf(dialect, () =>
            door.waiting(SAM, { page: 1, limit: 10 })
          )
        ).filter(sql => /review_states/i.test(sql) && /order by/i.test(sql));
        expect(reads.length).toBeGreaterThan(0);
        const count = (sql: string, pattern: RegExp) =>
          (sql.match(pattern) ?? []).length;
        expect(
          reads.map(sql => ({
            stages: count(sql, /[`"]stage[`"]\s*=/g),
            assigneeIds: count(sql, /[`"]assignee_id[`"]\s+(?:not\s+)?in/gi),
          })),
          reads.join("\n\n")
        ).toEqual(reads.map(() => ({ stages: 1, assigneeIds: 2 })));
      });

      it("reaches every page of work past what one request reads", async () => {
        // 1,005 parts no one may read come first, then 10 Sam may: more hidden parts than one window
        // holds. The list reads on, a window at a time, until it has the page and one more, so both
        // pages of 5 are reachable and the first says there is a next.
        current = await bootSteps(dialect);
        await people();
        await person(app(), "sam", [
          ["read", PAGES],
          ["sign-off", PAGES],
        ]);
        // In batched inserts: a thousand statements one by one is slow on a busy database.
        await seedStates(
          app(),
          Array.from({ length: 1005 }, () => partOf(PAGES, randomUUID(), null)),
          "legal",
          { definitionHash: HASH }
        );
        const later = new Date("2026-11-03T10:00:00.000Z");
        const readable: string[] = [];
        for (let n = 0; n < 10; n += 1) {
          const id = await entry(app(), PAGES);
          readable.push(id);
          await seedState(app(), partOf(PAGES, id, null), "legal", {
            definitionHash: HASH,
            enteredAt: later,
          });
        }
        const SAM: Who = { kind: "person", id: "sam" };

        const first = await door.waiting(SAM, { page: 1, limit: 5 });
        const second = await door.waiting(SAM, { page: 2, limit: 5 });
        expect(first.items).toHaveLength(5);
        expect(first.meta).toMatchObject({ hasNext: true });
        expect(second.items).toHaveLength(5);
        expect(second.meta).toMatchObject({ total: 10, hasNext: false });
        expect(
          [...first.items, ...second.items]
            .map(item => (item.document as Doc).entryId)
            .sort()
        ).toEqual([...readable].sort());
      });

      it("lists for a key scoped to one role only that role's work", async () => {
        // A key scoped to one of its owner's roles acts as that role alone: work assigned to the
        // owner's other role, or to the owner, is not its to see.
        current = await bootSteps(dialect);
        await people();
        await person(app(), "olga", []);
        const deskA = await role(app(), "desk-a", [
          ["read", PAGES],
          ["update", PAGES],
        ]);
        const deskB = await role(app(), "desk-b", [
          ["read", PAGES],
          ["update", PAGES],
        ]);
        await giveRole(app(), "olga", deskA);
        await giveRole(app(), "olga", deskB);
        const toA = await entry(app(), PAGES);
        const toB = await entry(app(), PAGES);
        const toOlga = await entry(app(), PAGES);
        for (const [id, assignee] of [
          [toA, { kind: "role", id: deskA }],
          [toB, { kind: "role", id: deskB }],
          [toOlga, { kind: "user", id: "olga" }],
        ] as const) {
          await seedState(app(), partOf(PAGES, id, null), "writing", {
            definitionHash: HASH,
            assignee,
          });
        }
        const key: Who = {
          kind: "key",
          owner: "olga",
          role: deskA,
          roleSlug: "desk-a",
          grants: [
            ["read", PAGES],
            ["update", PAGES],
          ],
        };

        const waiting = await door.waiting(key, { page: 1, limit: 10 });
        expect(
          waiting.items.map(item => (item.document as Doc).entryId)
        ).toEqual([toA]);
        expect(waiting.meta).toMatchObject({ total: 1 });
      });

      it("lists for a key its owner's roles' work, never the owner's own", async () => {
        // A key, even a full-access one, stands for its roles and never for its owner in person:
        // work assigned to the owner by name waits for the owner, signed in, not for their key.
        current = await bootSteps(dialect);
        await people();
        await person(app(), "olga", []);
        const desk = await role(app(), "desk-o", [
          ["read", PAGES],
          ["update", PAGES],
        ]);
        await giveRole(app(), "olga", desk);
        const toDesk = await entry(app(), PAGES);
        const toOlga = await entry(app(), PAGES);
        for (const [id, assignee] of [
          [toDesk, { kind: "role", id: desk }],
          [toOlga, { kind: "user", id: "olga" }],
        ] as const) {
          await seedState(app(), partOf(PAGES, id, null), "writing", {
            definitionHash: HASH,
            assignee,
          });
        }
        const ids = async (who: Who) =>
          (await door.waiting(who, { page: 1, limit: 10 })).items
            .map(item => (item.document as Doc).entryId)
            .sort();
        const key: Who = {
          kind: "key",
          owner: "olga",
          grants: [
            ["read", PAGES],
            ["update", PAGES],
          ],
        };

        expect(await ids(key)).toEqual([toDesk]);
        expect(await ids({ kind: "person", id: "olga" })).toEqual(
          [toDesk, toOlga].sort()
        );
      });

      it("names no one for a part in a stage with no step out of it", async () => {
        current = await bootSteps(dialect, undefined, {
          collections: [briefs],
        });
        await person(app(), "alice", [
          ["read", BRIEFS],
          ["update", BRIEFS],
        ]);
        const id = await entry(app(), BRIEFS);
        await seedState(app(), partOf(BRIEFS, id, null), "done", {
          definitionHash: workflowDefinitionHash(straight),
        });

        const parts = partsOf(
          await door.reviewState(ALICE, { collection: BRIEFS, id })
        );

        expect(parts).toEqual([
          expect.objectContaining({ stage: "done", waitingFor: null }),
        ]);
      });

      it("lists a part no step has moved yet where its workflow starts in a review stage", async () => {
        // Briefs start in Draft, whose one step approves: an unpublished Brief that no step has
        // moved has no review state yet and still waits there for whoever may approve it, as its
        // own review state says. A Page no step has moved waits in Writing, whose step submits,
        // which is the writer's, not a review: it is not listed.
        current = await bootSteps(dialect, undefined, {
          collections: [briefs],
        });
        await people();
        await person(app(), "pia", [
          ["read", BRIEFS],
          ["publish", BRIEFS],
        ]);
        const PIA: Who = { kind: "person", id: "pia" };
        const unmoved = await entry(app(), BRIEFS);
        await entry(app(), PAGES);

        expect(
          partsOf(
            await door.reviewState(PIA, { collection: BRIEFS, id: unmoved })
          )
        ).toEqual([
          expect.objectContaining({
            stage: "draft",
            enteredAt: null,
            steps: [expect.objectContaining({ name: "finish", mayTake: true })],
          }),
        ]);

        const waiting = await door.waiting(PIA, { page: 1, limit: 10 });
        expect(
          waiting.items.map(item => ({
            entryId: (item.document as Doc).entryId,
            stage: item.stage,
          }))
        ).toEqual([{ entryId: unmoved, stage: "draft" }]);
        expect(waiting.meta).toMatchObject({ total: 1 });
        expect(
          (await door.waiting(ALICE, { page: 1, limit: 10 })).items
        ).toEqual([]);
      });

      it("walks unmoved parts and review states by its cursor, each once, as parts join and leave", async () => {
        // Five Briefs created in one second (SQLite and MySQL keep whole seconds, so they tie on
        // it) and two review states entered at that same moment wait for Pia. Walked two at a
        // time, while a new Brief joins the end and an unmoved Brief not yet reached leaves (a
        // step moves it to Done, which waits for no one), every part comes exactly once, in the
        // list's order, and the walk is the whole list as it then stands.
        current = await bootSteps(dialect, undefined, {
          collections: [briefs],
        });
        await person(app(), "pia", [
          ["read", BRIEFS],
          ["publish", BRIEFS],
        ]);
        const PIA: Who = { kind: "person", id: "pia" };
        const moment = new Date(Date.UTC(2026, 10, 1, 10, 0, 0));
        const unmoved: string[] = [];
        for (let n = 0; n < 5; n += 1) unmoved.push(await entry(app(), BRIEFS));
        await createdAtOf(app(), BRIEFS, unmoved, moment);
        for (let n = 0; n < 2; n += 1) {
          await seedState(
            app(),
            partOf(BRIEFS, await entry(app(), BRIEFS), null),
            "draft",
            {
              definitionHash: workflowDefinitionHash(straight),
              enteredAt: moment,
            }
          );
        }
        const idsOf = (page: { items: Doc[] }) =>
          page.items.map(item => String((item.document as Doc).entryId));

        const before = idsOf(await door.waiting(PIA, { page: 1, limit: 50 }));
        expect(before).toHaveLength(7);
        let page = await door.waiting(PIA, { page: 1, limit: 2 });
        const walked = idsOf(page);
        // One joins the end; one not yet reached leaves.
        const joined = await entry(app(), BRIEFS);
        await createdAtOf(
          app(),
          BRIEFS,
          [joined],
          new Date(moment.getTime() + 60_000)
        );
        const leaving = before[before.length - 1];
        await seedState(app(), partOf(BRIEFS, leaving, null), "done", {
          definitionHash: workflowDefinitionHash(straight),
        });
        for (let pages = 1; page.meta.nextBefore !== undefined; pages += 1) {
          expect(pages, "the walk ends").toBeLessThan(10);
          page = await door.waiting(PIA, {
            limit: 2,
            before: String(page.meta.nextBefore),
          });
          walked.push(...idsOf(page));
        }

        const whole = await door.waiting(PIA, { page: 1, limit: 50 });
        expect(new Set(walked).size, "no part comes twice").toBe(walked.length);
        expect(walked).toEqual(idsOf(whole));
        expect(walked).toContain(joined);
        expect(walked).not.toContain(leaving);
        expect(whole.meta).toMatchObject({ total: 7 });
      });

      it("lists a document's unmoved parts in each language its reader may read, and no other", async () => {
        // Minutes start in Draft and are read in every language but Spanish: an unmoved Minute
        // waits for Pia in its shared part, English and Arabic, never in Spanish.
        // Per language, as every installation keeps a localized collection's translatable fields.
        current = await bootSteps(dialect, undefined, {
          collections: [minutes],
          perLanguageStorage: true,
        });
        await person(app(), "pia", [
          ["read", MINUTES],
          ["publish", MINUTES],
        ]);
        const PIA: Who = { kind: "person", id: "pia" };
        const id = await entry(app(), MINUTES);

        const waiting = await door.waiting(PIA, { page: 1, limit: 10 });

        expect(
          waiting.items.map(item => ({
            entryId: (item.document as Doc).entryId,
            part: item.part,
            stage: item.stage,
          }))
        ).toEqual([
          { entryId: id, part: null, stage: "draft" },
          { entryId: id, part: "en", stage: "draft" },
          { entryId: id, part: "ar", stage: "draft" },
        ]);
      });

      it("walks one document's unmoved parts across pages, from the part it stopped at", async () => {
        // An unmoved Minute waits in its shared part, English and Arabic (Spanish is unreadable).
        // Walked two at a time, the second page goes on from the document's English part: Arabic
        // alone, neither part of the first page again.
        current = await bootSteps(dialect, undefined, {
          collections: [minutes],
          perLanguageStorage: true,
        });
        await person(app(), "pia", [
          ["read", MINUTES],
          ["publish", MINUTES],
        ]);
        const PIA: Who = { kind: "person", id: "pia" };
        const id = await entry(app(), MINUTES);
        const partsOfPage = (page: { items: Doc[] }) =>
          page.items.map(item => ({
            entryId: (item.document as Doc).entryId,
            part: item.part,
          }));

        const first = await door.waiting(PIA, { limit: 2, page: 1 });
        const second = await door.waiting(PIA, {
          limit: 2,
          before: String(first.meta.nextBefore),
        });

        expect(partsOfPage(first)).toEqual([
          { entryId: id, part: null },
          { entryId: id, part: "en" },
        ]);
        expect(partsOfPage(second)).toEqual([{ entryId: id, part: "ar" }]);
        expect(second.meta.nextBefore).toBeUndefined();
      });

      it("walks unmoved parts of two collections created in one second, each once", async () => {
        // Two Briefs and a Minute created in the same second, in collections that both start in
        // Draft: tied on time, they are ordered by collection, then document, then part. Walked
        // one at a time, every part comes once and the walk is the whole list.
        current = await bootSteps(dialect, undefined, {
          collections: [briefs, minutes],
          perLanguageStorage: true,
        });
        await person(app(), "pia", [
          ["read", BRIEFS],
          ["publish", BRIEFS],
          ["read", MINUTES],
          ["publish", MINUTES],
        ]);
        const PIA: Who = { kind: "person", id: "pia" };
        const moment = new Date(Date.UTC(2026, 10, 1, 10, 0, 0));
        const briefIds = [
          await entry(app(), BRIEFS),
          await entry(app(), BRIEFS),
        ];
        const minute = await entry(app(), MINUTES);
        await createdAtOf(app(), BRIEFS, briefIds, moment);
        await createdAtOf(app(), MINUTES, [minute], moment);
        const keysOf = (page: { items: Doc[] }) =>
          page.items.map(
            item => `${(item.document as Doc).entryId}:${String(item.part)}`
          );

        let page = await door.waiting(PIA, { limit: 1, page: 1 });
        const walked = keysOf(page);
        for (let pages = 1; page.meta.nextBefore !== undefined; pages += 1) {
          expect(pages, "the walk ends").toBeLessThan(10);
          page = await door.waiting(PIA, {
            limit: 1,
            before: String(page.meta.nextBefore),
          });
          walked.push(...keysOf(page));
        }

        const whole = await door.waiting(PIA, { page: 1, limit: 50 });
        expect(new Set(walked).size, "no part comes twice").toBe(walked.length);
        expect(walked).toEqual(keysOf(whole));
        expect(walked).toHaveLength(5);
      });

      it("walks unmoved parts created in the server zone's daylight-saving gap, each once, at the time they were created", async () => {
        // On a server in Berlin, 02:30 on 29 March 2026 is a wall clock that never happens there
        // (the clocks go from 02:00 to 03:00). A Brief created at 02:30 UTC and another at 03:10
        // UTC are walked one at a time: the first page's cursor holds 02:30, so the second Brief
        // (after it, though before 03:30) is still reached, and each lists when it was created.
        // Read as a Berlin time, 02:30 would become 03:30, and the walk would skip it.
        runIn("Europe/Berlin");
        current = await bootSteps(dialect, undefined, {
          collections: [briefs],
        });
        await person(app(), "pia", [
          ["read", BRIEFS],
          ["publish", BRIEFS],
        ]);
        const PIA: Who = { kind: "person", id: "pia" };
        const inGap = new Date("2026-03-29T02:30:00.000Z");
        const after = new Date("2026-03-29T03:10:00.000Z");
        const first = await entry(app(), BRIEFS);
        const second = await entry(app(), BRIEFS);
        await createdAtOf(app(), BRIEFS, [first], inGap);
        await createdAtOf(app(), BRIEFS, [second], after);
        const seen = (page: { items: Doc[] }) =>
          page.items.map(item => ({
            entryId: (item.document as Doc).entryId,
            enteredAt: new Date(String(item.enteredAt)).toISOString(),
          }));

        let page = await door.waiting(PIA, { limit: 1, page: 1 });
        const walked = seen(page);
        for (let pages = 1; page.meta.nextBefore !== undefined; pages += 1) {
          expect(pages, "the walk ends").toBeLessThan(5);
          page = await door.waiting(PIA, {
            limit: 1,
            before: String(page.meta.nextBefore),
          });
          walked.push(...seen(page));
        }

        expect(walked).toEqual([
          { entryId: first, enteredAt: inGap.toISOString() },
          { entryId: second, enteredAt: after.toISOString() },
        ]);
      });

      it("names a part's last move: its latest step, by whom, from where to where, with the comment", async () => {
        current = await bootSteps(dialect);
        await people();
        const id = await entry(app(), PAGES);

        await door.takeStep(ALICE, {
          ...(await seenPage(id, "send", 0)),
          comment: "Ready for legal",
        });
        const sent = (await onlyPart(door, id)).lastMove as Doc;
        await door.takeStep(ALICE, {
          ...(await seenPage(id, "park", 1)),
          comment: "Waiting on photos",
        });
        const parked = (await onlyPart(door, id)).lastMove as Doc;

        expect(sent).toEqual({
          kind: "workflow-submit",
          actor: expect.objectContaining({ kind: "person", id: "alice" }),
          at: expect.anything(),
          from: "writing",
          to: "legal",
          comment: "Ready for legal",
        });
        expect(Number.isNaN(new Date(String(sent.at)).getTime())).toBe(false);
        expect(parked).toEqual({
          kind: "workflow-move",
          actor: expect.objectContaining({ kind: "person", id: "alice" }),
          at: expect.anything(),
          from: "legal",
          to: "hold",
          comment: "Waiting on photos",
        });
      });

      it("names a Single it refuses over several documents by the slug the caller named, never its id", async () => {
        current = await bootSteps(dialect);
        await people();
        await app().nextly.updateSingle({
          slug: "banner" as never,
          data: { title: "Hello", _overwrite: true },
        } as never);
        const banner = (await app().nextly.findSingle({
          slug: "banner" as never,
          status: "all",
        } as never)) as Doc;

        // Alice may read Pages, not the Banner.
        const answer = await door.stepMany(ALICE, {
          step: "send",
          documents: [
            {
              document: { single: "banner" },
              parts: [null],
              seen: [{ part: null, revision: 0, version: String(banner._rev) }],
            },
          ],
        });

        expect(answer.moved).toEqual([]);
        expect(answer.refused).toEqual([
          expect.objectContaining({ single: "banner", code: "NOT_FOUND" }),
        ]);
        expect(JSON.stringify(answer.refused)).not.toContain(String(banner.id));
      });

      it("names each part's version under review: a language's newest, and the shared part's newest in any language", async () => {
        current = await bootSteps(dialect);
        await person(app(), "alice", [
          ["read", POSTS],
          ["update", POSTS],
        ]);
        const id = await entry(app(), POSTS);
        // Spanish saved after English, so the shared part's newest version is the Spanish one.
        await saveIn(app(), POSTS, id, "es", { title: "Hola" });

        const parts = partsOf(
          await door.reviewState(ALICE, { collection: POSTS, id })
        );
        const reviewed = (part: string | null) =>
          parts.find(each => each.part === part)?.reviewedVersionNo;

        // The same version core reviews and approves for each part.
        expect(reviewed("en")).toBe(await shownVersion(app(), POSTS, id, "en"));
        expect(reviewed("es")).toBe(await shownVersion(app(), POSTS, id, "es"));
        expect(reviewed(null)).toBe(await shownVersion(app(), POSTS, id, null));
        expect(reviewed(null)).toBe(reviewed("es"));
        expect(Number(reviewed("en"))).toBeLessThan(Number(reviewed("es")));
        // A language never saved has nothing under review.
        expect(reviewed("ar")).toBeNull();

        // English saved again, after Spanish: the shared part's version under review moves with it.
        await saveIn(app(), POSTS, id, "en", { title: "Hello again" });
        const later = partsOf(
          await door.reviewState(ALICE, { collection: POSTS, id })
        );
        const reviewedLater = (part: string | null) =>
          later.find(each => each.part === part)?.reviewedVersionNo;
        expect(reviewedLater("en")).toBe(
          await shownVersion(app(), POSTS, id, "en")
        );
        expect(reviewedLater(null)).toBe(
          await shownVersion(app(), POSTS, id, null)
        );
        expect(reviewedLater(null)).toBe(reviewedLater("en"));
        expect(reviewedLater("es")).toBe(reviewed("es"));
        expect(Number(reviewedLater("es"))).toBeLessThan(
          Number(reviewedLater("en"))
        );
      });

      it("reads the version history once, however many parts the document has", async () => {
        // Each part's version under review comes from one grouped read: a document kept in three
        // languages and a shared part reads the history as often as one kept in none.
        current = await bootSteps(dialect);
        await person(app(), "alice", [
          ["read", POSTS],
          ["update", POSTS],
          ["read", PAGES],
          ["update", PAGES],
        ]);
        const post = await entry(app(), POSTS);
        await saveIn(app(), POSTS, post, "es", { title: "Hola" });
        await saveIn(app(), POSTS, post, "ar", { title: "Marhaba" });
        const page = await entry(app(), PAGES);
        const historyReads = async (collection: string, id: string) =>
          (
            await statementsOf(dialect, () =>
              door.reviewState(ALICE, { collection, id })
            )
          ).filter(statement => statement.includes("nextly_versions"));

        const onePart = await historyReads(PAGES, page);
        const fourParts = await historyReads(POSTS, post);
        // The reads did reach the history: a count of none would equal none.
        expect(onePart.length).toBeGreaterThan(0);
        // Both lists in the message, so a failure names the statement that differs.
        expect(
          fourParts.length,
          `1 part:\n${onePart.join("\n")}\n\n4 parts:\n${fourParts.join("\n")}`
        ).toBe(onePart.length);
      });

      it("names no last move for a part that never moved, though another part did", async () => {
        current = await bootSteps(dialect);
        await person(app(), "alice", [
          ["read", PAGES],
          ["update", PAGES],
          ["read", POSTS],
          ["update", POSTS],
        ]);
        const fresh = await entry(app(), PAGES);
        const post = await entry(app(), POSTS);
        await door.takeStep(ALICE, {
          document: { collection: POSTS, id: post },
          step: "send",
          parts: ["en"],
          seen: [
            {
              part: "en",
              revision: 0,
              version: await versionOf(app(), POSTS, post, "en"),
            },
          ],
        });

        const page = partsOf(
          await door.reviewState(ALICE, { collection: PAGES, id: fresh })
        );
        const parts = partsOf(
          await door.reviewState(ALICE, { collection: POSTS, id: post })
        );
        const moveOf = (part: string | null) =>
          parts.find(each => each.part === part)?.lastMove;

        expect(page).toEqual([expect.objectContaining({ lastMove: null })]);
        expect(moveOf("en")).toEqual(
          expect.objectContaining({ kind: "workflow-submit", to: "legal" })
        );
        expect(moveOf("es")).toBeNull();
        expect(moveOf(null)).toBeNull();
      });

      it("names a part's removed stage: the stage it is stored in, by its last known label, while it reads as the first stage", async () => {
        current = await bootSteps(dialect);
        await people();
        // Two Pages sit in stages the workflow's code no longer has, one of them labelled in
        // Settings before it was removed; a third sits in a stage the workflow still has.
        const shelved = await entry(app(), PAGES);
        const checked = await entry(app(), PAGES);
        const inLegal = await entry(app(), PAGES);
        const fresh = await entry(app(), PAGES);
        await seedState(app(), partOf(PAGES, shelved, null), "archive", {
          definitionHash: HASH,
        });
        await seedState(app(), partOf(PAGES, checked, null), "factcheck", {
          definitionHash: HASH,
        });
        await seedState(app(), partOf(PAGES, inLegal, null), "legal", {
          definitionHash: HASH,
        });
        await writeWorkflowSettings(
          stateDb(app()),
          "editorial",
          { stages: { factcheck: { label: "Fact check" } } },
          null,
          null
        );

        // Still read as the first stage, as every step reads it: only the new field says more.
        expect(await onlyPart(door, shelved)).toMatchObject({
          stage: "writing",
          stageLabel: "Writing",
          removedStage: { name: "archive", label: "archive" },
        });
        expect((await onlyPart(door, checked)).removedStage).toEqual({
          name: "factcheck",
          label: "Fact check",
        });
        expect(await onlyPart(door, inLegal)).toMatchObject({
          stage: "legal",
          removedStage: null,
        });
        // A part never moved has no review state, so no stage of one to have been removed.
        expect(await onlyPart(door, fresh)).toMatchObject({
          stage: "writing",
          removedStage: null,
        });
      });

      it("says whether a part's stage is a review stage: one an approval leaves, whatever its name or primary step", async () => {
        current = await bootSteps(dialect);
        await people();
        // Writing has a step out, but a submit; Legal check is left by Clear; On hold's primary
        // step is a move, but Fast-track approves out of it; Cleared allows publishing and only a
        // request for changes leaves it; a stage removed from code reads as Writing.
        const stages = ["writing", "legal", "hold", "cleared", "archive"];
        const ids: Record<string, string> = {};
        for (const stage of stages) {
          ids[stage] = await entry(app(), PAGES);
          await seedState(app(), partOf(PAGES, ids[stage], null), stage, {
            definitionHash: HASH,
          });
        }
        const read: Record<string, unknown> = {};
        for (const stage of stages) {
          read[stage] = (await onlyPart(door, ids[stage])).reviewStage;
        }
        expect(read).toEqual({
          writing: false,
          legal: true,
          hold: true,
          cleared: false,
          archive: false,
        });
      });

      it("tells each waiting part's kind of stage: whether it allows publishing, whether an approval leaves it, and its last move, in collections and Singles", async () => {
        current = await bootSteps(dialect);
        const { ada, rex } = await writerAndReviewer();
        // Wren may take every step out of every stage of Pages and the Banner, and brought none of
        // them where they stand, so each waits for her.
        await person(app(), "wren", [
          ["read", PAGES],
          ["update", PAGES],
          ["sign-off", PAGES],
          ["read", BANNER],
          ["update", BANNER],
          ["sign-off", BANNER],
        ]);
        const WREN: Who = { kind: "person", id: "wren" };
        const page = async () => {
          const id = await entry(app(), PAGES);
          return { id, document: { collection: PAGES, id } };
        };
        // One Page in each kind of stage: still being written (never moved), in review, approved,
        // and sent back with a request for changes, which stands in Writing as a draft does.
        const drafting = await page();
        await seedState(app(), partOf(PAGES, drafting.id, null), "writing", {
          definitionHash: HASH,
        });
        const inReview = await page();
        await stepOn(door, ada, inReview.document, "send");
        const approved = await page();
        await stepOn(door, ada, approved.document, "send");
        await stepOn(door, rex, approved.document, "clear");
        const sentBack = await page();
        await stepOn(door, ada, sentBack.document, "send");
        await stepOn(door, rex, sentBack.document, "bounce", "Cite the ruling");
        // The Banner, a Single, sent back too: its last move is read as a collection's is.
        const banner = await bannerId();
        await stepOn(door, ada, { single: BANNER }, "send");
        await stepOn(
          door,
          rex,
          { single: BANNER },
          "bounce",
          "Shorter, please"
        );
        // Left in a stage the workflow no longer has: it waits in Needs attention as stranded,
        // never here, so no waiting part stands in a removed stage.
        const stranded = await page();
        await seedState(app(), partOf(PAGES, stranded.id, null), "archive", {
          definitionHash: HASH,
        });

        const { items } = await door.waiting(WREN, { page: 1, limit: 50 });
        const byEntry = new Map(
          items.map(item => [String((item.document as Doc).entryId), item])
        );
        const kindOf = (id: string) => {
          const item = byEntry.get(id);
          return item === undefined
            ? undefined
            : {
                stage: item.stage,
                publishable: item.publishable,
                reviewStage: item.reviewStage,
                lastMove: item.lastMove,
              };
        };
        const moved = (kind: string, to: string) => ({
          kind,
          at: expect.anything(),
          to,
        });

        expect(kindOf(drafting.id)).toEqual({
          stage: "writing",
          publishable: false,
          reviewStage: false,
          lastMove: null,
        });
        expect(kindOf(inReview.id)).toEqual({
          stage: "legal",
          publishable: false,
          reviewStage: true,
          lastMove: moved("workflow-submit", "legal"),
        });
        expect(kindOf(approved.id)).toEqual({
          stage: "cleared",
          publishable: true,
          reviewStage: false,
          lastMove: moved("workflow-approve", "cleared"),
        });
        expect(kindOf(sentBack.id)).toEqual({
          stage: "writing",
          publishable: false,
          reviewStage: false,
          lastMove: moved("workflow-request-changes", "writing"),
        });
        expect(kindOf(banner)).toEqual({
          stage: "writing",
          publishable: false,
          reviewStage: false,
          lastMove: moved("workflow-request-changes", "writing"),
        });
        expect(byEntry.has(stranded.id)).toBe(false);
        // Only what a list draws a stage's kind from: no actor, no comment.
        expect(
          Object.keys(byEntry.get(sentBack.id)?.lastMove as Doc).sort()
        ).toEqual(["at", "kind", "to"]);
        // The same move the document's own review read names, for a Page and for the Banner.
        for (const [id, document] of [
          [sentBack.id, sentBack.document],
          [approved.id, approved.document],
          [banner, { single: BANNER }],
        ] as const) {
          const own = partsOf(await door.reviewState(WREN, document))[0]
            ?.lastMove as Doc;
          const listed = byEntry.get(id)?.lastMove as Doc;
          expect(
            { kind: listed.kind, at: listed.at, to: listed.to },
            id
          ).toEqual({ kind: own.kind, at: own.at, to: own.to });
        }
      });

      it("reads a page's last moves once per collection and once per Single, however many parts wait", async () => {
        current = await bootSteps(dialect);
        const { ada } = await writerAndReviewer();
        await person(app(), "sam", [
          ["read", PAGES],
          ["sign-off", PAGES],
          ["read", BANNER],
          ["sign-off", BANNER],
        ]);
        const SAM: Who = { kind: "person", id: "sam" };
        // The Banner in review, beside Pages in review: a page holding both kinds of document.
        await bannerId();
        await stepOn(door, ada, { single: BANNER }, "send");
        const send = async (count: number) => {
          for (let n = 0; n < count; n += 1) {
            const id = await entry(app(), PAGES);
            await stepOn(door, ada, { collection: PAGES, id }, "send");
          }
        };
        const counted = async () => {
          // The clocks the read's caches keep time by are frozen, so an answer still fresh for the
          // warm-up read cannot lapse during the counted one and add a read to it alone.
          vi.useFakeTimers({ toFake: ["performance", "Date"] });
          try {
            await storedSchemaSeq(app().adapter, { fresh: true });
            await door.waiting(SAM, { page: 1, limit: 50 });
            let read: { items: Doc[] } = { items: [] };
            const statements = await statementsOf(dialect, async () => {
              read = await door.waiting(SAM, { page: 1, limit: 50 });
            });
            return { statements, items: read.items };
          } finally {
            vi.useRealTimers();
          }
        };
        const eventReads = (statements: readonly string[]) =>
          statements.filter(statement =>
            statement.includes("nextly_content_event")
          );

        await send(3);
        const few = await counted();
        await send(12);
        const many = await counted();

        // Both pages read last moves, for the Pages and the Banner alike.
        expect(few.items).toHaveLength(4);
        expect(many.items).toHaveLength(16);
        for (const item of [...few.items, ...many.items]) {
          expect(item.lastMove).toMatchObject({ kind: "workflow-submit" });
        }
        // Two statements for Pages and two for the Banner, whatever the page holds: the latest
        // event of each document's parts, then those events.
        expect(
          eventReads(many.statements),
          eventReads(many.statements).join("\n")
        ).toHaveLength(4);
        expect(eventReads(few.statements)).toHaveLength(4);
        expect(
          many.statements.length,
          `4 parts:\n${few.statements.join("\n")}\n\n16 parts:\n${many.statements.join("\n")}`
        ).toBe(few.statements.length);
      });
    });
    describe("trusted code naming a document or a part that does not exist", () => {
      const MISSING = "00000000-0000-4000-8000-000000000000";
      const sendOf = (
        document: Doc,
        part: string | null,
        version = "1"
      ): Doc => ({
        document,
        step: "send",
        parts: [part],
        seen: [{ part, revision: 0, version }],
      });
      const codeOf = (call: Promise<unknown>) =>
        call.then(
          () => "answered",
          (error: { code?: string }) => error.code
        );

      it("refuses a step on a document that does not exist as not found, and writes nothing", async () => {
        current = await bootSteps(dialect);

        const code = await codeOf(
          app().nextly.workflows.takeStep(
            sendOf({ collection: PAGES, id: MISSING }, null) as never
          )
        );

        expect(code).toBe("NOT_FOUND");
        expect(await stateOf(app(), partOf(PAGES, MISSING, null))).toBeNull();
      });

      it("refuses a step naming a language the site does not have, and writes nothing", async () => {
        current = await bootSteps(dialect);
        const id = await entry(app(), POSTS);

        const code = await codeOf(
          app().nextly.workflows.takeStep(
            sendOf({ collection: POSTS, id }, "xx") as never
          )
        );

        expect(code).toBe("VALIDATION_ERROR");
        expect(await stateOf(app(), partOf(POSTS, id, "xx"))).toBeNull();
      });

      it("refuses a step naming a language on a document kept in none, and writes nothing", async () => {
        current = await bootSteps(dialect);
        const id = await entry(app(), PAGES);

        const code = await codeOf(
          app().nextly.workflows.takeStep(
            sendOf({ collection: PAGES, id }, "en") as never
          )
        );

        expect(code).toBe("VALIDATION_ERROR");
        expect(await stateOf(app(), partOf(PAGES, id, "en"))).toBeNull();
      });

      it("refuses an assignment on a missing document or an unknown part, and writes nothing", async () => {
        current = await bootSteps(dialect);
        await person(app(), "rita", [
          ["sign-off", POSTS],
          ["sign-off", PAGES],
        ]);
        const id = await entry(app(), POSTS);
        const assign = (document: Doc, part: string | null) =>
          codeOf(
            app().nextly.workflows.assign({
              assignments: [
                {
                  document,
                  part,
                  revision: 0,
                  assignee: { kind: "user", id: "rita" },
                },
              ],
            } as never)
          );

        expect(await assign({ collection: PAGES, id: MISSING }, null)).toBe(
          "NOT_FOUND"
        );
        expect(await assign({ collection: POSTS, id }, "xx")).toBe(
          "VALIDATION_ERROR"
        );
        expect(await stateOf(app(), partOf(PAGES, MISSING, null))).toBeNull();
        expect(await stateOf(app(), partOf(POSTS, id, "xx"))).toBeNull();
      });

      it("refuses each such document of a move over several, and writes nothing for it", async () => {
        current = await bootSteps(dialect);
        await person(app(), "rita", [
          ["sign-off", POSTS],
          ["sign-off", PAGES],
        ]);
        const id = await entry(app(), POSTS);

        const stepped = await app().nextly.workflows.stepMany({
          step: "send",
          documents: [
            {
              document: { collection: PAGES, id: MISSING },
              parts: [null],
              seen: [{ part: null, revision: 0, version: "1" }],
            },
            {
              document: { collection: POSTS, id },
              parts: ["xx"],
              seen: [{ part: "xx", revision: 0, version: "1" }],
            },
          ],
        } as never);
        const assigned = await app().nextly.workflows.assignMany({
          assignments: [
            {
              document: { collection: PAGES, id: MISSING },
              part: null,
              revision: 0,
              assignee: { kind: "user", id: "rita" },
            },
            {
              document: { collection: POSTS, id },
              part: "xx",
              revision: 0,
              assignee: { kind: "user", id: "rita" },
            },
          ],
        } as never);

        expect(stepped.moved).toEqual([]);
        expect(stepped.refused.map(each => each.code)).toEqual([
          "NOT_FOUND",
          "VALIDATION_ERROR",
        ]);
        expect(assigned.assigned).toEqual([]);
        expect(assigned.refused.map(each => each.code)).toEqual([
          "NOT_FOUND",
          "VALIDATION_ERROR",
        ]);
        expect(await stateOf(app(), partOf(PAGES, MISSING, null))).toBeNull();
        expect(await stateOf(app(), partOf(POSTS, id, "xx"))).toBeNull();
      });
    });

    it("tells trusted code it may take every step but an approval or a request for changes, as a step refuses those", async () => {
      current = await bootSteps(dialect);
      const id = await entry(app(), PAGES);
      await seedState(app(), partOf(PAGES, id, null), "legal", {
        definitionHash: HASH,
      });
      const document = { collection: PAGES, id };

      const state = (await app().nextly.workflows.reviewState({
        document,
      })) as unknown as Doc;
      const steps = stepsByName(partsOf(state)[0]);
      const clear = await app()
        .nextly.workflows.takeStep({
          document,
          step: "clear",
          parts: [null],
          seen: [
            {
              part: null,
              revision: 1,
              version: await versionOf(app(), PAGES, id, null),
            },
          ],
        })
        .then(
          () => null,
          (error: { code?: string }) => error.code
        );

      expect(steps.park.mayTake).toBe(true);
      expect(steps.clear.mayTake).toBe(false);
      expect(steps.bounce.mayTake).toBe(false);
      // Trusted code may publish past the workflow, as the publish gate lets it.
      expect(state.mayPublishWithoutReview).toBe(true);
      // As the step itself answers trusted code.
      expect(clear).toBe("FORBIDDEN");
    });
  }
);
