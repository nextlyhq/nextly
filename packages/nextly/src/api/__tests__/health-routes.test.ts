/**
 * The health check's methods are its rows of the REST operations table: the route file exports a
 * handler for each row's method and for no other, so the method a request is answered by and the
 * one the document lists are one declaration.
 *
 * What separates a correct declaration from a plausible broken one: a method the route file
 * answers that no row declares (a `POST` added beside `GET`), or a row whose method the file does
 * not export, which Next.js would answer 405.
 */
import { describe, expect, it } from "vitest";

import * as health from "../health";
import { HEALTH_OPERATIONS } from "../rest-operations/table-health";

/** The HTTP methods a Next.js route file can export a handler for. */
const ROUTE_METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
];

describe("the health check's methods", () => {
  it("are exactly its rows' methods", () => {
    const exported = ROUTE_METHODS.filter(
      method =>
        typeof (health as Record<string, unknown>)[method] === "function"
    );
    expect(exported.sort()).toEqual(
      HEALTH_OPERATIONS.map(operation => operation.verb).sort()
    );
    // Both are on the one path the route file is mounted at.
    expect(
      new Set(HEALTH_OPERATIONS.map(operation => operation.path.join("/")))
    ).toEqual(new Set(["health"]));
  });
});
