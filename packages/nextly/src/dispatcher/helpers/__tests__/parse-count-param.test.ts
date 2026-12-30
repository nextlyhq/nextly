/**
 * `?count=` parsing contract: a list's REST count option becomes the service's
 * count options.
 *
 * - Absent or `exact`: no option, so the list counts every entry, as it always
 *   has.
 * - `capped`: counted up to the cap.
 * - `none`: the total is skipped, and no count runs at all.
 * - Anything else is refused with a 400 rather than read as one of these, so
 *   a typo can never change what a list counts.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors";
import { parseCountParam } from "../validation";

describe("parseCountParam", () => {
  it("asks for no option when the param is absent or exact", () => {
    expect(parseCountParam(undefined)).toEqual({});
    expect(parseCountParam(null)).toEqual({});
    expect(parseCountParam("")).toEqual({});
    expect(parseCountParam("exact")).toEqual({});
  });

  it("counts up to the cap for capped", () => {
    expect(parseCountParam("capped")).toEqual({ countUpTo: 1000 });
  });

  it("skips the total for none", () => {
    expect(parseCountParam("none")).toEqual({ skipTotal: true });
  });

  it("refuses an unrecognized value with a 400 naming the three it takes", () => {
    let thrown: unknown;
    try {
      parseCountParam("skip");
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NextlyError);
    expect((thrown as NextlyError).statusCode).toBe(400);
    expect(JSON.stringify((thrown as NextlyError).publicData)).toContain(
      '\\"none\\"'
    );
  });

  it("refuses a near-miss rather than reading it as one it knows", () => {
    expect(() => parseCountParam("None")).toThrow(NextlyError);
    expect(() => parseCountParam("nothing")).toThrow(NextlyError);
  });
});
