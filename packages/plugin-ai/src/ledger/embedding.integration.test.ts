/**
 * Embeddings on a started site, on each dialect, held to the monthly budgets
 * and recorded in the ledger as a task's run is: under the package's own
 * task `embedding`, priced by the tokens they send, counted towards the
 * site's, the person's and the task's spend; and refused before anything is
 * sent when a budget has no room, or when one applies and the embedding
 * model has no price, to the code that asked.
 */
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { AI_PLUGIN_NAME } from "../name";

import { EMBED_TOKENS } from "./__tests__/model-server";
import { PRICE, startLedgerSite, type LedgerTestSite } from "./__tests__/site";
import { secondsUntilNextMonth } from "./month";
import { monthSpends } from "./spend";
import { wholeNumber } from "./totals";

const SLOW = 180_000;
const NONE = { site: null, perPerson: null, tasks: [] };
/** What an embedding costs at $1,000 per million tokens: 6 tokens. */
const EMBED_COST = EMBED_TOKENS * 1_000;

describe.each(getConfiguredTestDialects())(
  "embeddings through the AI budgets and ledger on %s",
  (dialect: TestDialect) => {
    let t: LedgerTestSite;
    const month = () => new Date().toISOString().slice(0, 7);
    const embeddingsSent = () =>
      t.models.requests.filter(each => each.path.endsWith("/embeddings"))
        .length;

    beforeAll(async () => {
      t = await startLedgerSite(dialect);
    }, SLOW);

    afterAll(async () => {
      await t?.destroy();
    });

    beforeEach(async () => {
      await t.clear();
    });

    it(
      "records an embedding under the package's embedding task, priced by what it sent, and counts it",
      async () => {
        const embedded = await t.embed(["a red bicycle", "a white wall"]);
        expect(embedded.code).toBeNull();
        expect(embedded.output).toHaveLength(2);
        // Core is handed the cost the row was given.
        expect(embedded.usage?.estimatedCostMicroUsd).toBe(EMBED_COST);

        const rows = await t.rows();
        expect(
          rows.map(row => ({
            taskOwner: row.taskOwner,
            taskName: row.taskName,
            role: row.role,
            model: row.model,
            tokensIn: wholeNumber(row.tokensIn),
            tokensOut: wholeNumber(row.tokensOut),
            cost: wholeNumber(row.costMicroUsd),
            personId: row.personId,
            result: row.result,
          }))
        ).toEqual([
          {
            taskOwner: AI_PLUGIN_NAME,
            taskName: "embedding",
            role: "embedding",
            model: "vectors",
            tokensIn: EMBED_TOKENS,
            tokensOut: 0,
            cost: EMBED_COST,
            personId: t.ownerId,
            result: "kept",
          },
        ]);
        expect(
          await monthSpends(t.ledger().db, month(), [
            { kind: "site" },
            { kind: "person", personId: t.ownerId },
            { kind: "task", owner: AI_PLUGIN_NAME, name: "embedding" },
          ])
        ).toEqual([EMBED_COST, EMBED_COST, EMBED_COST]);
      },
      SLOW
    );

    it(
      "prices an embedding its fallback answered at the fallback's price, though both name one model",
      async () => {
        t.models.failEmbeddings = true;
        try {
          const embedded = await t.embed(["a red bicycle"]);
          expect(embedded.code).toBeNull();
          // The fallback's price: 6 tokens at $3,000 per million.
          expect(embedded.usage?.estimatedCostMicroUsd).toBe(
            EMBED_TOKENS * 3_000
          );
        } finally {
          t.models.failEmbeddings = false;
        }
        expect(
          (await t.rows()).map(row => [
            row.provider,
            row.model,
            wholeNumber(row.costMicroUsd),
          ])
        ).toEqual([["backup", "vectors", EMBED_TOKENS * 3_000]]);
        expect(
          await monthSpends(t.ledger().db, month(), [{ kind: "site" }])
        ).toEqual([EMBED_TOKENS * 3_000]);
      },
      SLOW
    );

    it(
      "asks the model the embedding was checked against, though the role is saved again before the call",
      async () => {
        const runtime = t.runtime();
        const real = runtime.role.bind(runtime);
        let asked = 0;
        // From the second look on, the role names another model, as a save
        // between the budget check and the call would leave it.
        const role = vi
          .spyOn(runtime, "role")
          .mockImplementation(async name => {
            asked += 1;
            const resolved = await real(name);
            return asked === 1 ? resolved : { ...resolved, model: "unchecked" };
          });
        const sentBefore = t.models.requests.length;
        try {
          expect((await t.embed(["a red bicycle"])).code).toBeNull();
        } finally {
          role.mockRestore();
        }
        expect(
          t.models.requests.slice(sentBefore).map(each => each.body.model)
        ).toEqual(["vectors"]);
        expect((await t.rows()).map(row => row.model)).toEqual(["vectors"]);
      },
      SLOW
    );

    it(
      "refuses an embedding a budget has no room for before anything is sent, with 429 and Retry-After",
      async () => {
        try {
          await t.seed({ costMicroUsd: 10_000_000 });
          expect(
            (
              await t.route("PUT", "budgets", t.ownerKey, {
                ...NONE,
                site: 10,
              })
            ).status
          ).toBe(200);
          const sentBefore = embeddingsSent();
          const refused = await t.embed(["a red bicycle"]);
          expect(refused.code).toBe("AI_BUDGET_USED_UP");
          expect(refused.status).toBe(429);
          expect(
            Math.abs(
              (refused.retryAfterSeconds ?? 0) -
                secondsUntilNextMonth(new Date())
            )
          ).toBeLessThan(30);
          expect(embeddingsSent()).toBe(sentBefore);
          expect(
            (await t.rows()).filter(row => row.taskName === "embedding")
          ).toEqual([]);
        } finally {
          await t.route("PUT", "budgets", t.ownerKey, NONE);
        }
      },
      SLOW
    );

    it(
      "refuses an embedding while a budget applies and the embedding model has no price",
      async () => {
        try {
          await t.route("PUT", "budgets", t.ownerKey, { ...NONE, site: 1_000 });
          await t.route("PUT", "prices", t.ownerKey, {
            overrides: PRICE.overrides.filter(each => each.model !== "vectors"),
          });
          const sentBefore = embeddingsSent();
          const refused = await t.embed(["a red bicycle"]);
          expect(refused.code).toBe("AI_MODEL_NOT_PRICED");
          expect(embeddingsSent()).toBe(sentBefore);
        } finally {
          await t.route("PUT", "prices", t.ownerKey, PRICE);
          await t.route("PUT", "budgets", t.ownerKey, NONE);
        }
      },
      SLOW
    );
  }
);
