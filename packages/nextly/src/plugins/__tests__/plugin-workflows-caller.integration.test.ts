/**
 * `ctx.services.workflows` judges a plugin's reads as the person it names, whole: the same user
 * `nextly.find` is judged as, with every property a read hook may decide on.
 *
 * The permission checks ask a trimmed caller (an id, a method, roles), and that caller has no
 * claims, name or email. Were the read checks asked as it too, a hook that refuses whoever holds a
 * property would admit a person `nextly.find` refuses, and a hook that admits only whoever holds
 * one would refuse a person `nextly.find` admits. So each read and the submit is asked here, for
 * each person, the question `nextly.find` answers first: one answer through either.
 *
 * A call made on a request an API key authenticated is still judged by the key's own scope, never
 * its owner's.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../config";
import type { ApiKeyService } from "../../domains/auth/services/api-key-service";
import {
  bootSteps,
  entry,
  partOf,
  person,
  role,
  seedState,
  stateOf,
  versionOf,
  type Grant,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import { editorial } from "../../domains/workflows/__tests__/helpers/step-workflows";
import { workflowDefinitionHash } from "../../domains/workflows/hash";
import { NextlyError } from "../../errors";
import { createDynamicHandlers } from "../../routeHandler";
import type { AuthUserId } from "../../types/auth";
import { definePlugin, type PluginContext } from "../plugin-context";
import type { ServiceOpts } from "../service-opts";
import { getConfiguredTestDialects, type TestNextly } from "../test-nextly";

const READER = "pwc-reader";
const HASH = workflowDefinitionHash(editorial);

/** Read by every person but a suspended one: a person whose plan is not known is read. */
const PLANNED = "pwc_planned";
/** Read only by a person whose tenant claim is `acme`. */
const TENANTED = "pwc_tenanted";

const drafts = { status: true, versions: { drafts: true } } as const;

/**
 * A read hook refusing a caller by a property they may lack. A collection's own `access.read` rule
 * is handed the caller's id alone on every door, so only a read hook can decide on such a
 * property, and it is handed the user the call names.
 */
function refusing(test: (user: Record<string, unknown>) => boolean) {
  return ({ user, data }: { user?: unknown; data?: unknown }) => {
    // Trusted code names no user, and reads every document.
    if (user !== undefined && user !== null && test(user as never)) {
      throw NextlyError.forbidden({
        logContext: { reason: "test-read-hook-refused" },
      });
    }
    return data;
  };
}

const planned = defineCollection({
  slug: PLANNED,
  ...drafts,
  workflow: editorial,
  hooks: { beforeRead: [refusing(user => user.plan === "suspended")] },
  fields: [text({ name: "title" })],
});

const tenanted = defineCollection({
  slug: TENANTED,
  ...drafts,
  workflow: editorial,
  hooks: { beforeRead: [refusing(user => user.tenant !== "acme")] },
  fields: [text({ name: "title" })],
});

type Workflows = PluginContext["services"]["workflows"];

/** A plugin that keeps the context its `init` is handed, so a case calls as the plugin. */
const CAPTURE = "@test/pwc-capture";
const captured = new Map<string, PluginContext>();
const capturing = definePlugin({
  name: CAPTURE,
  version: "1.0.0",
  nextly: ">=0.0.0",
  init(ctx) {
    captured.set(CAPTURE, ctx);
  },
});

/** A plugin route reading a document's review state for the request's caller. */
const ROUTE = "@test/pwc-route";
const routePlugin = definePlugin({
  name: ROUTE,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    routes: [
      {
        method: "POST",
        path: "/review-state",
        checksAccess: true,
        handler: async (request, ctx) => {
          const { slug, id } = (await request.json()) as {
            slug: string;
            id: string;
          };
          try {
            await ctx.services.workflows.reviewState(
              { document: { collection: slug, id } },
              { as: "user", user: ctx.user ?? undefined }
            );
            return Response.json({ answer: "admitted" });
          } catch (error) {
            if (NextlyError.isNotFound(error) || NextlyError.isForbidden(error))
              return Response.json({ answer: "refused" });
            throw error;
          }
        },
      },
    ],
  },
});

const workflows = (): Workflows => {
  const ctx = captured.get(CAPTURE);
  if (!ctx) throw new Error("the capturing plugin was not initialised");
  return ctx.services.workflows;
};

type Answer = "admitted" | "refused";
type Person = NonNullable<ServiceOpts["user"]>;

/**
 * The reader, as a plugin names a person it acts for, with the further claims `claims` names: the
 * verified claims a session carries beside the identity, which the service hands on whole.
 */
const reader = (claims: Record<string, string> = {}): Person =>
  ({ id: READER as AuthUserId, ...claims }) as Person;

/** Whether `call` admits its caller: a refusal, not found or forbidden, is `refused`. */
async function answerOf(call: () => Promise<boolean>): Promise<Answer> {
  try {
    return (await call()) ? "admitted" : "refused";
  } catch (error) {
    if (NextlyError.isNotFound(error) || NextlyError.isForbidden(error)) {
      return "refused";
    }
    throw error;
  }
}

/** The answer `nextly.find` gives `user` for the document `id` of `slug`. */
function findAnswer(
  t: TestNextly,
  slug: string,
  id: string,
  user: Person
): Promise<Answer> {
  return answerOf(async () => {
    const found = (await t.nextly.find({
      collection: slug as never,
      where: { id: { equals: id } },
      status: "all",
      overrideAccess: false,
      user,
    } as never)) as { items: { id?: unknown }[] };
    return found.items.some(item => item.id === id);
  });
}

/** Each call of the service, asked whether it admits `user` to a document of `slug` of its own. */
const OPERATIONS: Record<
  string,
  (t: TestNextly, slug: string, user: Person) => Promise<Answer>
> = {
  async reviewState(t, slug, user) {
    const id = await entry(t, slug);
    return answerOf(async () => {
      await workflows().reviewState(
        { document: { collection: slug, id } },
        { as: "user", user }
      );
      return true;
    });
  },
  async submit(t, slug, user) {
    const id = await entry(t, slug);
    const answer = await answerOf(async () => {
      await workflows().submit(
        {
          document: { collection: slug, id },
          parts: [null],
          seen: [
            {
              part: null,
              revision: 0,
              version: await versionOf(t, slug, id, null),
            },
          ],
          comment: "Ready for legal",
        },
        { as: "user", user }
      );
      return true;
    });
    // A refused submit moves nothing.
    const stage = (await stateOf(t, partOf(slug, id, null)))?.stage;
    expect(stage).toBe(answer === "admitted" ? "legal" : undefined);
    return answer;
  },
  async waiting(t, slug, user) {
    const id = await entry(t, slug);
    await seedState(t, partOf(slug, id, null), "writing", {
      definitionHash: HASH,
      assignee: { kind: "user", id: READER },
    });
    return answerOf(async () => {
      const answer = await workflows().waiting(
        { limit: 100 },
        { as: "user", user }
      );
      return answer.items.some(
        item => "id" in item.document && item.document.id === id
      );
    });
  },
};

/** The same person, named with the properties a read hook decides on. */
const PEOPLE: {
  name: string;
  slug: string;
  user: Person;
  expected: Answer;
}[] = [
  {
    name: "a person with no plan",
    slug: PLANNED,
    user: reader(),
    expected: "admitted",
  },
  {
    name: "a suspended person",
    slug: PLANNED,
    user: reader({ plan: "suspended" }),
    expected: "refused",
  },
  {
    name: "a person whose tenant claim is admitted",
    slug: TENANTED,
    user: reader({ tenant: "acme" }),
    expected: "admitted",
  },
  {
    name: "a person whose tenant claim is not",
    slug: TENANTED,
    user: reader({ tenant: "rival" }),
    expected: "refused",
  },
];

describe.each(getConfiguredTestDialects())(
  "ctx.services.workflows judges reads as the person named, whole (%s)",
  dialect => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await bootSteps(dialect, [capturing, routePlugin], {
        collections: [planned, tenanted],
      });
      await person(t, READER, [
        ["read", PLANNED],
        ["update", PLANNED],
        ["read", TENANTED],
        ["update", TENANTED],
      ]);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
      captured.clear();
    });

    describe.each(Object.keys(OPERATIONS))("%s", operation => {
      it.each(PEOPLE)(
        "answers $name as nextly.find does",
        async ({ slug, user, expected }) => {
          const probe = await entry(t, slug);
          const found = await findAnswer(t, slug, probe, user);
          expect(found).toBe(expected);

          const answered = await OPERATIONS[operation](t, slug, user);

          expect(answered).toBe(found);
        }
      );
    });

    describe("a call on a request an API key authenticated", () => {
      /** A role-based key the reader mints, holding exactly `grants`: its secret. */
      async function keyHolding(
        label: string,
        grants: readonly Grant[]
      ): Promise<string> {
        const roleId = await role(t, `pwc-key-${label}`, grants);
        const keys = t.getService("apiKeyService") as unknown as ApiKeyService;
        const { key } = await keys.createApiKey(READER, {
          name: `key ${label}`,
          tokenType: "role-based",
          roleId,
          expiresIn: "unlimited",
        });
        return key;
      }

      /** The plugin route's answer for a document of `slug`, on a request made with `key`. */
      async function routeAnswer(
        key: string,
        slug: string,
        id: string
      ): Promise<Answer> {
        const params = ["plugins", ...ROUTE.split("/"), "review-state"];
        const response = await createDynamicHandlers().POST(
          new Request(`http://localhost/api/${params.join("/")}`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${key}`,
              origin: "http://localhost",
              "content-type": "application/json",
            },
            body: JSON.stringify({ slug, id }),
          }),
          { params: Promise.resolve({ params }) }
        );
        expect(response.status).toBe(200);
        return ((await response.json()) as { answer: Answer }).answer;
      }

      it("is judged by the key's own scope, never its owner's", async () => {
        // The owner may read and edit; one key may only edit, the other may read too.
        const editing = await keyHolding("edit", [["update", PLANNED]]);
        const reading = await keyHolding("read", [
          ["read", PLANNED],
          ["update", PLANNED],
        ]);
        const id = await entry(t, PLANNED);

        expect(await OPERATIONS.reviewState(t, PLANNED, reader())).toBe(
          "admitted"
        );
        expect(await routeAnswer(editing, PLANNED, id)).toBe("refused");
        expect(await routeAnswer(reading, PLANNED, id)).toBe("admitted");
      });
    });
  }
);
