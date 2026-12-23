/**
 * A read's `select` means one thing on every door.
 *
 * The same selections are read through the Direct API, REST and an operation
 * run through the operations' run path, for a collection's list, one entry by
 * id and a Single, and each door must answer the same fields:
 *
 * - `{ body: false }`: every field but `body`;
 * - `{ title: true, body: false }`: `title` alone (the `true` entry chooses);
 * - `{ body: false, summary: false }`: every field but those two.
 *
 * What separates a correct path from a plausible broken one: a door that
 * ignores `false` answers `body`; a door that refuses an all-`false` selection
 * answers a 400; a door that drops `false` entries before the read answers the
 * whole document. Each is caught by naming the field that must be absent, on a
 * document where it holds a value, and the fields that must be present.
 *
 * The operation is a fixture read through the run path, which hands it the
 * site's Direct API checked as the person running it.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import {
  account,
  adapterOf,
  makeSuperAdmin,
  minute,
} from "../../../cli/__tests__/helpers/local-people";
import { defineCollection, defineSingle, text } from "../../../config";
import type {
  OperationDefinition,
  OperationRunContext,
} from "../../../operations/definition";
import {
  assembleOperationList,
  type OperationList,
} from "../../../operations/list";
import { readOperation } from "../../../operations/__tests__/fixtures";
import { NO_ROWS } from "../../../operations/__tests__/run-fixtures";
import { LOCAL_AND_DEPLOY_APPROVALS } from "../../../operations/run/approval";
import { localCaller } from "../../../operations/run/local-door";
import { LOCAL_SITE } from "../../../operations/run/local-site";
import type { RunCaller } from "../../../operations/run/request";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";

const ORIGIN = "http://localhost";

/** The collection every door reads. */
const POSTS = "fsed-posts";
/** The Single every door reads. */
const NOTICE = "fsed-notice";

/** Three fields, each holding a value, so an absent one was left out. */
const CONTENT_FIELDS = [
  text({ name: "title" }),
  text({ name: "body" }),
  text({ name: "summary" }),
];

const COLLECTIONS = [
  defineCollection({
    slug: POSTS,
    dbName: "fsed_posts",
    fields: CONTENT_FIELDS,
  }),
];

const SINGLES = [
  defineSingle({
    slug: NOTICE,
    fields: CONTENT_FIELDS,
  }),
];

const VALUES = { title: "Hello", body: "The body", summary: "In short" };

/** Each selection, and the content fields its answer carries (and lacks). */
const CASES: ReadonlyArray<{
  name: string;
  select: Record<string, boolean>;
  present: readonly string[];
  absent: readonly string[];
}> = [
  {
    name: "{ body: false }",
    select: { body: false },
    present: ["title", "summary"],
    absent: ["body"],
  },
  {
    name: "{ title: true, body: false }",
    select: { title: true, body: false },
    present: ["title"],
    absent: ["body", "summary"],
  },
  {
    name: "an all-false selection",
    select: { body: false, summary: false },
    present: ["title"],
    absent: ["body", "summary"],
  },
];

/** What one door answers for one read: the document's keys and content values. */
type Answer = Record<string, unknown>;

/** Which read: the list's one entry, the entry by id, or the Single. */
type Read = "list" | "byId" | "single";

const READS: readonly Read[] = ["list", "byId", "single"];

/** The fixture operation's input: which read, and the selection. */
const READ_INPUT = z.object({
  read: z.enum(["list", "byId", "single"]),
  id: z.string(),
  select: z.record(z.string(), z.boolean()),
});

/**
 * A read through the run path: the Direct API the door hands the operation,
 * with the selection it was given.
 */
const readThroughRunPath: OperationDefinition = readOperation({
  id: `${POSTS}.read`,
  command: [POSTS, "read"],
  input: READ_INPUT,
  output: z.object({ document: z.record(z.string(), z.unknown()) }),
  examples: [
    {
      summary: "A post without its body",
      input: { read: "list", id: "1", select: { body: false } },
    },
  ],
  permission: { kind: "permission", name: `read-${POSTS}` },
  plan: undefined,
  run: async (context: OperationRunContext, input: unknown) => {
    const { read, id, select } = READ_INPUT.parse(input);
    if (context.site === null) throw new Error("the door gave no site data");
    const nextly = context.site.nextly;
    if (read === "single") {
      return {
        document: (await nextly.findSingle({ slug: NOTICE, select })) as Answer,
      };
    }
    if (read === "byId") {
      return {
        document: (await nextly.findByID({
          collection: POSTS,
          id,
          select,
        })) as Answer,
      };
    }
    const found = await nextly.find({ collection: POSTS, select });
    return { document: found.items[0] as Answer };
  },
});

/** A REST GET as Ada, signed in: the response's status and body. */
async function restGet(
  segments: string[],
  select: Record<string, boolean>
): Promise<{ status: number; body: unknown }> {
  const token = await signAccessToken(
    buildClaims({
      userId: "ada",
      email: "ada@example.test",
      name: "Ada",
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  const search = `?select=${encodeURIComponent(JSON.stringify(select))}`;
  const req = new Request(`${ORIGIN}/api/${segments.join("/")}${search}`, {
    method: "GET",
    headers: { origin: ORIGIN, cookie: `nextly_session=${token}` },
  });
  const res = await createDynamicHandlers().GET(req, {
    params: Promise.resolve({ params: segments }),
  });
  return { status: res.status, body: await res.json() };
}

describe.each(getConfiguredTestDialects())(
  "a read's select means one thing on every door (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let list: OperationList;
    let ada: RunCaller;
    let postId = "";

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        collections: COLLECTIONS,
        singles: SINGLES,
      });
      // Ada may read everything, so every door answers every field she may
      // read and only the selection decides which come back.
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      const created = await t.nextly.create({
        collection: POSTS,
        data: VALUES,
      });
      postId = String((created.item as { id: unknown }).id);
      await t.nextly.updateSingle({
        slug: NOTICE,
        data: { ...VALUES, _overwrite: true },
      } as never);
      list = await assembleOperationList({ core: [readThroughRunPath] });
      ada = localCaller(
        adapterOf(t),
        {
          kind: "person",
          person: {
            kind: "person",
            userId: "ada",
            email: "ada@example.test",
            name: "Ada",
            role: "",
            chosen: false,
          },
        },
        { collections: COLLECTIONS, singles: SINGLES }
      );
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** The Direct API, checked as Ada, as the other two doors read. */
    async function direct(read: Read, select: Record<string, boolean>) {
      const asAda = { user: { id: "ada" }, overrideAccess: false } as const;
      if (read === "single") {
        return (await t.nextly.findSingle({
          slug: NOTICE,
          select,
          ...asAda,
        })) as Answer;
      }
      if (read === "byId") {
        return (await t.nextly.findByID({
          collection: POSTS,
          id: postId,
          select,
          ...asAda,
        })) as Answer;
      }
      const found = await t.nextly.find({
        collection: POSTS,
        select,
        ...asAda,
      });
      return found.items[0] as Answer;
    }

    async function rest(read: Read, select: Record<string, boolean>) {
      const segments =
        read === "single"
          ? ["singles", NOTICE]
          : read === "byId"
            ? ["collections", POSTS, "entries", postId]
            : ["collections", POSTS, "entries"];
      const { status, body } = await restGet(segments, select);
      expect(status, JSON.stringify(body)).toBe(200);
      if (read === "list") return (body as { items: Answer[] }).items[0];
      // A Single's read is the bare document; an entry's is under `item`
      // where the route wraps it.
      const wrapped = body as { item?: Answer };
      return wrapped.item ?? (body as Answer);
    }

    async function operation(read: Read, select: Record<string, boolean>) {
      const outcome = await list.run(
        {
          operation: readThroughRunPath.id,
          input: { read, id: postId, select },
          door: "local",
          caller: ada,
        },
        {
          activity: NO_ROWS,
          approval: LOCAL_AND_DEPLOY_APPROVALS,
          site: LOCAL_SITE,
        }
      );
      expect(outcome.status, String(outcome.error)).toBe("done");
      return (outcome.result as { document: Answer }).document;
    }

    /** The content fields one answer carries, by name, with their values. */
    function contentOf(answer: Answer): Record<string, unknown> {
      return Object.fromEntries(
        CONTENT_FIELDS.map(field => field.name)
          .filter(name => name in answer)
          .map(name => [name, answer[name]])
      );
    }

    for (const read of READS) {
      for (const { name, select, present, absent } of CASES) {
        it(`answers ${name} with the same fields on every door (${read})`, async () => {
          const answers = {
            direct: await direct(read, select),
            rest: await rest(read, select),
            operation: await operation(read, select),
          };
          const expected = Object.fromEntries(
            present.map(field => [field, VALUES[field as keyof typeof VALUES]])
          );
          for (const [door, answer] of Object.entries(answers)) {
            expect(contentOf(answer), door).toEqual(expected);
            for (const field of absent) {
              expect(answer, door).not.toHaveProperty(field);
            }
            // The id stays in every answer, whatever the selection says.
            expect(answer, door).toHaveProperty("id");
          }
          // And the doors agree on every key, system fields included.
          const keys = (answer: Answer) => Object.keys(answer).sort();
          expect(keys(answers.rest), "rest").toEqual(keys(answers.direct));
          expect(keys(answers.operation), "operation").toEqual(
            keys(answers.direct)
          );
        }, 60_000);
      }
    }

    /** What each door says when it refuses: the first problem's path and words. */
    async function refusals(read: Read, select: Record<string, boolean>) {
      const problemOf = (data: unknown) =>
        (data as { errors?: Array<{ path: string; message: string }> })
          ?.errors?.[0];

      let directProblem: unknown;
      try {
        await direct(read, select);
      } catch (error) {
        directProblem = problemOf(
          (error as { publicData?: unknown }).publicData
        );
      }

      const segments =
        read === "single"
          ? ["singles", NOTICE]
          : read === "byId"
            ? ["collections", POSTS, "entries", postId]
            : ["collections", POSTS, "entries"];
      const { status, body } = await restGet(segments, select);
      expect(status, JSON.stringify(body)).toBe(400);
      const restProblem = problemOf(
        (body as { error?: { data?: unknown } }).error?.data
      );

      const outcome = await list.run(
        {
          operation: readThroughRunPath.id,
          input: { read, id: postId, select },
          door: "local",
          caller: ada,
        },
        {
          activity: NO_ROWS,
          approval: LOCAL_AND_DEPLOY_APPROVALS,
          site: LOCAL_SITE,
        }
      );
      expect(outcome.status).not.toBe("done");
      const operationProblem = problemOf(
        (outcome.error as { publicData?: unknown } | undefined)?.publicData
      );

      return { directProblem, restProblem, operationProblem };
    }

    for (const read of READS) {
      it(`refuses a false entry naming no field in the same words on every door (${read})`, async () => {
        // `bdoy` is a typo for `body`: answering it would hand back the very
        // field the caller meant to leave out.
        const what = read === "single" ? "this Single" : "this collection";
        const expected = {
          path: "select.bdoy",
          message: `"bdoy" is not a field of ${what}, so select cannot leave it out.`,
        };
        const { directProblem, restProblem, operationProblem } = await refusals(
          read,
          { bdoy: false }
        );
        expect(directProblem, "direct").toMatchObject(expected);
        expect(restProblem, "rest").toMatchObject(expected);
        expect(operationProblem, "operation").toMatchObject(expected);
      }, 60_000);
    }
  }
);
