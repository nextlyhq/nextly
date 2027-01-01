/**
 * Every kind of an error's public data is a plain record to whoever hands it on, as a server
 * action's state and a response's body do. A kind declared as an `interface` is not one: it has no
 * index signature, so code that hands the data on stops compiling. Held by the types, which the
 * package's type check reads.
 */
import { describe, expect, expectTypeOf, it } from "vitest";

import { NextlyError } from "../nextly-error";
import type { PublicData } from "../public-data";

/** The data as a state or a body holds it. */
const handedOn = (data: PublicData): Readonly<Record<string, unknown>> =>
  data ?? {};

describe("an error's public data", () => {
  it("is a plain record, whichever kind it is", () => {
    expectTypeOf<NonNullable<PublicData>>().toExtend<
      Readonly<Record<string, unknown>>
    >();
    const { publicData } = NextlyError.conflict({ message: "No." });
    expect(handedOn(publicData)).toEqual({});
  });
});
