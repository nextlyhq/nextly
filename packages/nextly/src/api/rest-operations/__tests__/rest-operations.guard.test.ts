/**
 * The REST router and the operations table agree: every operation the table declares is
 * answered as declared, and under the resources the table owns nothing is answered that the
 * table does not declare. The OpenAPI document is built from the table (`openapi.test.ts`), so
 * this is what keeps the document from listing an operation the router does not answer, or
 * missing one it does.
 *
 * What separates a router that reads the table from a plausible broken one: a branch of its own
 * answering a path under these resources before the table is asked (the walk finds its answer is
 * not the table's), a route param the router names differently from the table's path, and a row
 * that can never answer because another of the same shape is matched first.
 */
import { describe, expect, it } from "vitest";

import { parseRestRoute } from "../../../route-handler/route-parser";
import { parseRouteTable } from "../../../route-handler/routes/api-access";
import { indistinguishableRoutes, isValueSegment } from "../match";
import { REST_OPERATIONS } from "../table";

import { walkAnswers } from "./route-walk";

/** The router as the walk asks it. */
const router = (segments: readonly string[], method: string) =>
  parseRestRoute([...segments], method);

/** The table's own answer to a request, by the one matcher. */
const tableAnswer = (segments: readonly string[], method: string) =>
  parseRouteTable(undefined, REST_OPERATIONS, segments, method, {});

/** A request for `path`, each value given as `standIn`. */
function requestFor(path: readonly string[], standIn: string): string[] {
  return path.map(part => (isValueSegment(part) ? standIn : part));
}

describe("the REST router and the operations table", () => {
  it("declare each operation once, with a name of its own", () => {
    expect(indistinguishableRoutes(REST_OPERATIONS)).toEqual([]);
    const ids = REST_OPERATIONS.map(operation => operation.id);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });

  it("answer every declared operation as declared, its values under the table's names", () => {
    for (const operation of REST_OPERATIONS) {
      // A value no route spells, so the request names this operation and no sibling.
      const request = requestFor(operation.path, "w0rd");
      const values = Object.fromEntries(
        operation.path
          .filter(isValueSegment)
          .map(part => [part.slice(1), "w0rd"])
      );
      expect(
        router(request, operation.verb),
        `${operation.verb} /${request.join("/")}`
      ).toEqual({
        service: operation.service,
        operation: operation.operation,
        method: operation.method,
        routeParams: values,
      });
    }
  });

  it("answer a path under the table's resources the table does not declare with nothing", () => {
    // Words no route spells and the walk does not ask: a branch answering one of them anywhere
    // under these resources would be answering outside the table.
    for (const path of [
      ["collections", "posts", "entries", "export"],
      ["singles", "home", "archive"],
      ["me", "sessions"],
      ["api-keys", "rotate", "now"],
    ]) {
      for (const verb of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        const answer = router(path, verb);
        const expected = tableAnswer(path, verb);
        expect(answer?.method ?? null, `${verb} /${path.join("/")}`).toBe(
          expected?.method ?? null
        );
      }
    }
  });

  it("answer nothing under the table's resources that the table does not", () => {
    const answers = walkAnswers(
      router,
      REST_OPERATIONS.map(operation => operation.path)
    );
    const outside = answers.filter(walked => {
      const expected = tableAnswer(walked.path, walked.method);
      return (
        expected === null ||
        expected.service !== walked.answer.service ||
        expected.method !== walked.answer.method ||
        expected.operation !== walked.answer.operation ||
        JSON.stringify(Object.entries(expected.routeParams ?? {}).sort()) !==
          JSON.stringify(Object.entries(walked.answer.routeParams).sort())
      );
    });
    expect(
      outside.map(walked => `${walked.method} /${walked.path.join("/")}`)
    ).toEqual([]);
    // The walk reached the table's deepest routes and asked a great many requests: a walk that
    // answered little would agree with any router.
    const methods = new Set(answers.map(walked => walked.answer.method));
    expect(methods.has("restoreEntryVersion")).toBe(true);
    expect(methods.has("acceptSingleSuggestion")).toBe(true);
    expect(answers.length).toBeGreaterThan(10_000);
  });
});
