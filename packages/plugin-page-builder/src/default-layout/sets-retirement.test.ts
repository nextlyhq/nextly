import { describe, expect, it } from "vitest";

import { LAYOUT_REMOVAL_CONTEXT_KEY } from "../layout-removal/layout-removal-guard";

import { SETS_CARRY_OVER_CONTEXT_KEY } from "./carry-over";
import {
  refusesSetsOperation,
  SETS_READ_CONTEXT,
  withoutRetiredPageFields,
} from "./sets-retirement";

const CARRIED = { carried: true, started: true };
const RUNNING = { carried: false, started: true };
const NOT_YET = { carried: false, started: false };

/** The retired fields as a normalised write clears them. */
const CLEARED = { layout: null, noHeaderFooter: false };

describe("refusesSetsOperation", () => {
  it("refuses a person's read and every write once the sets are carried over", () => {
    for (const operation of ["create", "update", "delete"]) {
      expect(
        refusesSetsOperation(CARRIED, {
          operation,
          hasUser: false,
          context: undefined,
        })
      ).toBe(true);
    }
    expect(
      refusesSetsOperation(CARRIED, {
        operation: "read",
        hasUser: true,
        context: {},
      })
    ).toBe(true);
  });

  it("answers server code's own read with the empty store rather than refusing it", () => {
    expect(
      refusesSetsOperation(CARRIED, {
        operation: "read",
        hasUser: false,
        context: undefined,
      })
    ).toBe(false);
  });

  it("admits the plugin's own read made as a person, but not its write", () => {
    expect(
      refusesSetsOperation(CARRIED, {
        operation: "read",
        hasUser: true,
        context: { ...SETS_READ_CONTEXT },
      })
    ).toBe(false);
    expect(
      refusesSetsOperation(CARRIED, {
        operation: "update",
        hasUser: true,
        context: { ...SETS_READ_CONTEXT },
      })
    ).toBe(true);
  });

  it("admits every call of the carry-over itself", () => {
    expect(
      refusesSetsOperation(CARRIED, {
        operation: "delete",
        hasUser: false,
        context: { [SETS_CARRY_OVER_CONTEXT_KEY]: true },
      })
    ).toBe(false);
  });

  it("offers the sets as before until this process has seen them carried over", () => {
    expect(
      refusesSetsOperation(NOT_YET, {
        operation: "create",
        hasUser: true,
        context: undefined,
      })
    ).toBe(false);
  });
});

describe("refusesSetsOperation while the carry-over runs", () => {
  it("refuses every write to a set once the carry-over has started, but not a read", () => {
    expect(
      refusesSetsOperation(RUNNING, {
        operation: "update",
        hasUser: true,
        context: undefined,
      })
    ).toBe(true);
    expect(
      refusesSetsOperation(RUNNING, {
        operation: "read",
        hasUser: true,
        context: undefined,
      })
    ).toBe(false);
  });

  it("admits a set's fenced removal", () => {
    expect(
      refusesSetsOperation(RUNNING, {
        operation: "delete",
        hasUser: false,
        context: { [LAYOUT_REMOVAL_CONTEXT_KEY]: "token" },
      })
    ).toBe(false);
  });
});

describe("withoutRetiredPageFields", () => {
  it("clears the page's set", () => {
    expect(
      withoutRetiredPageFields({ title: "Home", layout: "set-promo" })
    ).toStrictEqual({
      ...CLEARED,
      title: "Home",
    });
  });

  it("turns the switch into None for each part the write does not choose", () => {
    expect(
      withoutRetiredPageFields({ noHeaderFooter: true, header: "h-own" })
    ).toStrictEqual({
      ...CLEARED,
      header: "h-own",
      noFooter: true,
    });
    // None left off, as a create's defaults send it, chooses nothing.
    expect(
      withoutRetiredPageFields({ noHeaderFooter: true, noHeader: false })
    ).toStrictEqual({
      ...CLEARED,
      noHeader: true,
      noFooter: true,
    });
  });

  it("keeps a part the page already chose itself over the switch a write sends", () => {
    expect(
      withoutRetiredPageFields(
        { noHeaderFooter: true },
        { header: "h-own", noHeader: false, footer: null, noFooter: false }
      )
    ).toStrictEqual({
      ...CLEARED,
      noFooter: true,
    });
  });

  it("stores the parts a named set draws, for each part the write and the page leave", () => {
    const promo = {
      header: "h-promo",
      noHeader: false,
      footer: null,
      noFooter: false,
    };
    expect(
      withoutRetiredPageFields({ layout: "set-promo" }, {}, promo)
    ).toStrictEqual({
      ...CLEARED,
      header: "h-promo",
      noHeader: false,
      footer: null,
      noFooter: false,
    });
    // The page's own footer choice stays its own.
    expect(
      withoutRetiredPageFields(
        { layout: "set-promo" },
        { noFooter: true },
        promo
      )
    ).toStrictEqual({
      ...CLEARED,
      header: "h-promo",
      noHeader: false,
    });
  });

  it("keeps a part the copy written to names over a switch sent with None left off", () => {
    expect(
      withoutRetiredPageFields(
        { noHeaderFooter: true, noHeader: false },
        { header: "h-own", noHeader: false }
      )
    ).toStrictEqual({
      ...CLEARED,
      noHeader: false,
      noFooter: true,
    });
  });

  it("keeps the meaning of a switch the copy holds when a write sends only a set", () => {
    expect(
      withoutRetiredPageFields(
        { layout: "set-promo" },
        { noHeaderFooter: true },
        null
      )
    ).toStrictEqual({ ...CLEARED, noHeader: true, noFooter: true });
  });

  it("clears a switch that is off without choosing anything", () => {
    expect(
      withoutRetiredPageFields({ noHeaderFooter: false, layout: null })
    ).toStrictEqual(CLEARED);
  });

  it("leaves a write that sends neither field alone", () => {
    expect(withoutRetiredPageFields({ title: "Home" })).toBeUndefined();
  });
});
