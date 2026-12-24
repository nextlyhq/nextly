/**
 * The router's answers under the table's resources, unchanged by moving them into the table.
 *
 * `route-answers.json` holds every answer the router gave on the walk (`route-walk.ts`), recorded
 * from the parsers as they were before the table, with `NEXTLY_RECORD_ROUTE_ANSWERS=1`. The
 * router now must give exactly those answers: the same requests answered, each with the same
 * service, operation, method and route params, and no other request answered.
 *
 * What separates a correct move from a plausible broken one: a route matched in a different
 * order (a collection named `count` read as the count route, or `schema` as a collection), a
 * route param under another name, a path with trailing segments answered where it was not or
 * no longer answered where it was.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { parseRestRoute } from "../../../route-handler/route-parser";

import { walkAnswers, type WalkedAnswer } from "./route-walk";

const FIXTURE = join(__dirname, "fixtures", "route-answers.json");

/** The router as the walk asks it. */
const router = (segments: readonly string[], method: string) =>
  parseRestRoute([...segments], method);

describe("the router's answers under the table's resources", () => {
  if (process.env.NEXTLY_RECORD_ROUTE_ANSWERS === "1") {
    it("records them", () => {
      const answers = walkAnswers(router);
      writeFileSync(FIXTURE, `${JSON.stringify(answers, null, 1)}\n`);
      expect(answers.length).toBeGreaterThan(0);
    });
    return;
  }

  it("are the recorded ones, request by request", () => {
    const recorded = JSON.parse(readFileSync(FIXTURE, "utf8")) as WalkedAnswer[];
    const now = walkAnswers(router);
    const key = (answer: WalkedAnswer) => `${answer.method} /${answer.path.join("/")}`;
    const nowByKey = new Map(now.map(answer => [key(answer), answer]));
    const missing = recorded.filter(answer => !nowByKey.has(key(answer)));
    const recordedKeys = new Set(recorded.map(key));
    const added = now.filter(answer => !recordedKeys.has(key(answer)));
    const changed = recorded.filter(answer => {
      const current = nowByKey.get(key(answer));
      return current !== undefined && JSON.stringify(current.answer) !== JSON.stringify(answer.answer);
    });
    expect({ missing: missing.map(key), added: added.map(key), changed: changed.map(key) }).toEqual({
      missing: [],
      added: [],
      changed: [],
    });
    // The fixture is not empty: a walk that answered nothing would agree with an empty record.
    expect(recorded.length).toBeGreaterThan(100);
  });
});
