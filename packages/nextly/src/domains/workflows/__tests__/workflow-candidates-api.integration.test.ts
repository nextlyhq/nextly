/**
 * What the Schema Builder's workflow picker and Settings read of the workflows a collection or
 * Single may name, through REST and the Direct API, on every configured dialect. Each case runs
 * through both doors against the same assertions.
 *
 * - The workflows list holds every workflow a Builder collection or Single may name, not only those
 *   something attaches: here the built-in Review, which nothing uses, with no attachments and
 *   nothing counted in any stage.
 * - A stage of such a workflow is labelled and coloured in Settings as any other's, and both lists
 *   show it so.
 * - The candidates list (`/workflows/candidates`) gives each workflow's slug, label, whether it is
 *   the built-in, and its stages as shown. It asks what the Builder's schema saves ask, so a schema
 *   editor reads it; reading settings alone does not.
 * - The fallbacks list (`/workflows/fallbacks`) gives the Builder collections and Singles whose
 *   workflow this start could not use, as a canonical list, to whoever may read the workflows.
 *
 * The plausible broken surfaces: a list of the registered workflows only, a settings write that
 * refuses a workflow nothing attaches, a candidates list built from its own copy of the stage
 * labels, and a candidates route gated by reading settings.
 */
// Set before the harness boots (env validation reads it once), so a session can be signed.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { defineWorkflow } from "../define-workflow";
import { publishWorkflowFallbacks, type WorkflowFallback } from "../registry";

import { person } from "./helpers/step-harness";

type Doc = Record<string, unknown>;

/** A code workflow attached to `cwa_memos`; the built-in Review is then offered unused. */
const legal = defineWorkflow({
  slug: "legal",
  label: "Legal check",
  stages: [
    { name: "draft", label: "Draft" },
    { name: "cleared", label: "Cleared", allowsPublish: true },
  ],
  steps: [
    {
      name: "clear",
      label: "Clear",
      kind: "approve",
      from: "draft",
      to: "cleared",
      permission: "clear",
    },
  ],
});

const memos = defineCollection({
  slug: "cwa_memos",
  status: true,
  versions: { drafts: true },
  workflow: legal,
  fields: [text({ name: "title" })],
});

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const app = (): TestNextly => {
  if (!current) throw new Error("not booted");
  return current;
};

async function boot(dialect: TestDialect): Promise<void> {
  current = await createTestNextly({ dialect, collections: [memos] });
}

/** Sam administers settings; Eddie edits schemas (all three settings writes, no read); Rita reads settings. */
const SAM = "sam";
const EDDIE = "eddie";
const RITA = "rita";
const NOBODY = "nobody";

async function people(): Promise<void> {
  await person(app(), SAM, [
    ["read", "settings"],
    ["update", "settings"],
  ]);
  await person(app(), EDDIE, [
    ["create", "settings"],
    ["update", "settings"],
    ["delete", "settings"],
  ]);
  await person(app(), RITA, [["read", "settings"]]);
  await person(app(), NOBODY, []);
}

/** A refusal as both doors report it: the HTTP status. */
interface Refusal {
  status: number;
}

interface Door {
  name: string;
  list(who: string): Promise<Doc[]>;
  candidates(who: string): Promise<{ items: Doc[]; meta: Doc }>;
  fallbacks(who: string): Promise<{ items: Doc[]; meta: Doc }>;
  read(who: string, slug: string): Promise<Doc>;
  update(who: string, slug: string, body: Doc): Promise<Doc>;
}

async function rest(
  method: "GET" | "PATCH",
  path: string[],
  who: string,
  body?: unknown
): Promise<Doc> {
  const token = await signAccessToken(
    buildClaims({
      userId: who,
      email: `${who}@example.test`,
      name: who,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  const handlers = createDynamicHandlers();
  const request = new Request(`http://localhost/api/${path.join("/")}`, {
    method,
    headers: {
      cookie: `nextly_session=${token}`,
      origin: "http://localhost",
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const context = { params: Promise.resolve({ params: path }) };
  const response =
    method === "GET"
      ? await handlers.GET(request, context)
      : await handlers.PATCH(request, context);
  const json = (await response.json()) as Doc;
  if (response.status >= 400) {
    const refusal: Refusal = { status: response.status };
    throw refusal;
  }
  return json;
}

const REST: Door = {
  name: "REST",
  list: async who => (await rest("GET", ["workflows"], who)).items as Doc[],
  candidates: async who =>
    (await rest("GET", ["workflows", "candidates"], who)) as {
      items: Doc[];
      meta: Doc;
    },
  fallbacks: async who =>
    (await rest("GET", ["workflows", "fallbacks"], who)) as {
      items: Doc[];
      meta: Doc;
    },
  read: (who, slug) => rest("GET", ["workflows", slug, "settings"], who),
  update: async (who, slug, body) =>
    (await rest("PATCH", ["workflows", slug, "settings"], who, body))
      .item as Doc,
};

/** A Direct API call made for the person `who`, its refusal reported as REST reports it. */
async function direct<T>(
  call: (args: Doc) => Promise<T>,
  who: string
): Promise<T> {
  try {
    return await call({ overrideAccess: false, user: { id: who } });
  } catch (error) {
    const failed = error as { statusCode?: number };
    if (typeof failed.statusCode !== "number") throw error;
    const refusal: Refusal = { status: failed.statusCode };
    throw refusal;
  }
}

/** The Direct API's workflows namespace, as this file calls it whatever its declared shape. */
const workflowsApi = () =>
  app().nextly.workflows as unknown as {
    list(args: Doc): Promise<{ items: Doc[] }>;
    candidates(args: Doc): Promise<{ items: Doc[]; meta: Doc }>;
    fallbacks(args: Doc): Promise<{ items: Doc[]; meta: Doc }>;
    settings: {
      read(args: Doc): Promise<Doc>;
      update(args: Doc): Promise<Doc>;
    };
  };

const DIRECT: Door = {
  name: "Direct API",
  list: async who =>
    (await direct(args => workflowsApi().list(args), who)).items,
  candidates: who => direct(args => workflowsApi().candidates(args), who),
  fallbacks: who => direct(args => workflowsApi().fallbacks(args), who),
  read: (who, slug) =>
    direct(args => workflowsApi().settings.read({ ...args, slug }), who),
  update: (who, slug, body) =>
    direct(
      args => workflowsApi().settings.update({ ...args, ...body, slug }),
      who
    ),
};

/** The HTTP status a call is refused with, or a failure when it answers. */
async function refusedWith(call: () => Promise<unknown>): Promise<number> {
  try {
    await call();
  } catch (error) {
    const refusal = error as Partial<Refusal>;
    if (typeof refusal.status === "number") return refusal.status;
    throw error;
  }
  throw new Error("expected a refusal, and the call answered");
}

describe.each(getConfiguredTestDialects())(
  "the workflows a Schema Builder entity may name, through the APIs (%s)",
  dialect => {
    describe.each([REST, DIRECT])("through $name", door => {
      it("lists every workflow a Builder entity may name, one nothing uses with no attachments and nothing counted", async () => {
        await boot(dialect);
        await people();

        const listed = await door.list(SAM);

        expect(listed.map(each => each.slug)).toEqual(["legal", "review"]);
        expect(listed.find(each => each.slug === "legal")).toMatchObject({
          collections: ["cwa_memos"],
          builtIn: false,
        });
        expect(listed.find(each => each.slug === "review")).toMatchObject({
          builtIn: true,
          configPath: null,
          collections: [],
          singles: [],
          setInBuilder: { collections: [], singles: [] },
          stageCounts: { drafting: 0, inReview: 0, approved: 0 },
        });
      });

      it("labels and colours a stage of a workflow nothing uses, and both lists show it", async () => {
        await boot(dialect);
        await people();

        const before = await door.read(SAM, "review");
        await door.update(SAM, "review", {
          revision: before.revision,
          labels: { inReview: { label: "With editors", colour: "#3366ff" } },
        });

        const review = (await door.list(SAM)).find(
          each => each.slug === "review"
        );
        expect(
          ((review?.stages ?? []) as Doc[]).find(
            stage => stage.name === "inReview"
          )
        ).toMatchObject({ shownLabel: "With editors", colour: "#3366ff" });
        const offered = (await door.candidates(EDDIE)).items.find(
          each => each.slug === "review"
        );
        expect(offered?.stages).toEqual([
          { name: "drafting", shownLabel: "Drafting", colour: null },
          { name: "inReview", shownLabel: "With editors", colour: "#3366ff" },
          { name: "approved", shownLabel: "Approved", colour: null },
        ]);
      });

      it("offers the candidates to a schema editor who may not read settings, and not to a settings reader", async () => {
        await boot(dialect);
        await people();

        const { items, meta } = await door.candidates(EDDIE);

        expect(items).toEqual([
          {
            slug: "legal",
            label: "Legal check",
            builtIn: false,
            stages: [
              { name: "draft", shownLabel: "Draft", colour: null },
              { name: "cleared", shownLabel: "Cleared", colour: null },
            ],
          },
          {
            slug: "review",
            label: "Review",
            builtIn: true,
            stages: [
              { name: "drafting", shownLabel: "Drafting", colour: null },
              { name: "inReview", shownLabel: "In review", colour: null },
              { name: "approved", shownLabel: "Approved", colour: null },
            ],
          },
        ]);
        expect(meta).toMatchObject({ total: 2 });
        expect(await refusedWith(() => door.candidates(RITA))).toBe(403);
        expect(await refusedWith(() => door.candidates(NOBODY))).toBe(403);
      });

      it("lists the Builder entities whose workflow this start could not use, to whoever may read the workflows", async () => {
        await boot(dialect);
        await people();
        const fallback: WorkflowFallback = {
          kind: "collection",
          slug: "cwa_news",
          workflow: "gone",
          reason: "missing",
          why: "the site defines no workflow named `gone`: define it in code, or name another.",
        };
        const previous = publishWorkflowFallbacks([fallback]);
        try {
          const { items, meta } = await door.fallbacks(RITA);
          expect(items).toEqual([fallback]);
          expect(meta).toMatchObject({ total: 1, page: 1, totalPages: 1 });
          expect(await refusedWith(() => door.fallbacks(NOBODY))).toBe(403);
        } finally {
          publishWorkflowFallbacks(previous);
        }
      });
    });
  }
);
